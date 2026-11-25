/**
 * The follower of a draft that runs: a change of the draft's files on disk
 * is started in place by the process that runs the app, and never beside an
 * operation that holds the draft; it waits for no thread while it holds the
 * draft, so that a caller that waits for the draft never waits for it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inPlaceHooks } from '../../host/src/run.ts';
import { BETWEEN_VERSIONS_MS, FOLLOW_MS, MAX_START_CHECK_MS, NOT_IN_TIME_AGAIN_MS, slowWords } from '../src/server-runs.ts';
import { counter, tempRoot } from './drafts-fixtures.ts';
import { statusAt } from './server-helpers.ts';
import { createDraft, eventually, inThisProcess, running } from './server-owner-helpers.ts';
import type { Here } from './server-owner-helpers.ts';

/** `p`, or undefined when it did not settle within `ms`. */
function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))]);
}

/** Writes `version` into the draft's definition on disk, as another process or a person would. */
function writeVersion(drafts: string, version: string, name = 'counter'): void {
  const file = join(drafts, name, 'app.oad.json');
  const definition = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...definition, version }));
}

/** Holds the draft as an operation on it does, until the function given back is called; the caller itself holds nothing. */
async function hold(h: Here, name: string): Promise<() => Promise<void>> {
  let entered!: () => void;
  let release!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  const until = new Promise<void>((r) => (release = r));
  const held = h.drafts.exclusive(name, async () => {
    entered();
    await until;
  });
  await inside;
  return async () => {
    release();
    await held;
  };
}

/** Makes every timing of a start answer `answer()` while it gives one, and the real timing after. */
function timings(h: Here, answer: () => 'busy' | 'not-in-time' | undefined): { asked: number } {
  const real = h.drafts.timeStart.bind(h.drafts);
  const count = { asked: 0 };
  Object.assign(h.drafts, {
    timeStart: async (...a: Parameters<typeof real>) => {
      count.asked++;
      const given = answer();
      return given === undefined ? real(...a) : given;
    },
  });
  return count;
}

/** Gates made by a test, opened when it ends, so that nothing it held keeps the test's runs from closing when it fails. */
const gates: (() => void)[] = [];

/** A gate that is open once `open` is called, and says whether something waited at it. */
function gate(): { reached: Promise<void>; wait: () => Promise<void>; open: () => void } {
  let reached!: () => void;
  let open!: () => void;
  const at = new Promise<void>((r) => (reached = r));
  const opened = new Promise<void>((r) => (open = r));
  gates.push(open);
  return {
    reached: at,
    wait: () => {
      reached();
      return opened;
    },
    open,
  };
}

/** Whether `p` settled, and with what, after `ms`. */
async function settledWithin<T>(p: Promise<T>, ms: number): Promise<{ value: T } | undefined> {
  return within(p.then((value) => ({ value })), ms);
}

test('an app between two versions, the one before closed and the next not serving yet or without its record, is waited for by a poll and answered with the version started, never as nothing runs', async (t) => {
  const { drafts } = tempRoot(t);
  // Before the runs are made, so that this comes first when the test ends, and their closing waits for nothing held.
  t.after(() => {
    inPlaceHooks.gap = undefined;
    for (const open of gates.splice(0)) open();
  });
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  assert.ok((await h.drafts.exclusive('counter', () => h.runs.open('counter'))).ok);
  assert.ok((await h.runs.locate('counter', { poll: true })) !== undefined);
  // The start in place is held where the version before has stopped serving and the next does not serve yet.
  const held = gate();
  inPlaceHooks.gap = held.wait;
  writeVersion(drafts, '1.0.1');
  await held.reached;
  const polled = h.runs.locate('counter', { poll: true });
  const viewed = h.road.view('counter', { since: 0 });
  assert.equal(await settledWithin(polled, 400), undefined, 'a poll was answered while the app was between two versions');
  inPlaceHooks.gap = undefined;
  held.open();
  const at = await polled;
  assert.equal(at?.version, '1.0.1');
  assert.equal(at?.current, true);
  const view = running(await viewed);
  assert.equal(view.version, '1.0.1');
  assert.equal(view.current, true);
  // The next version serves and its record is not written yet: that is waited for too.
  const proof = gate();
  const recordFor = h.runs.owners.recordFor.bind(h.runs.owners);
  Object.assign(h.runs.owners, {
    recordFor: async (...a: Parameters<typeof recordFor>) => {
      await proof.wait();
      return recordFor(...a);
    },
  });
  writeVersion(drafts, '1.0.2');
  await proof.reached;
  const later = h.runs.locate('counter', { poll: true });
  const laterView = h.road.view('counter', { since: 0 });
  assert.equal(await settledWithin(later, 400), undefined, 'a poll was answered before what runs had its record');
  proof.open();
  assert.equal((await later)?.version, '1.0.2');
  assert.equal(running(await laterView).version, '1.0.2');
});

test('a poll waits for an app between two versions for at most BETWEEN_VERSIONS_MS, and never while the next version is timed: the version before serves then', async (t) => {
  const { drafts } = tempRoot(t);
  // Before the runs are made, so that this comes first when the test ends, and their closing waits for nothing held.
  t.after(() => {
    inPlaceHooks.gap = undefined;
    for (const open of gates.splice(0)) open();
  });
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  assert.ok((await h.drafts.exclusive('counter', () => h.runs.open('counter'))).ok);
  // The timing of the version on disk is held: a poll is answered at once with the version that runs.
  const timing = gate();
  const real = h.drafts.timeStart.bind(h.drafts);
  Object.assign(h.drafts, {
    timeStart: async (...a: Parameters<typeof real>) => {
      await timing.wait();
      return real(...a);
    },
  });
  writeVersion(drafts, '1.0.1');
  await timing.reached;
  const during = await settledWithin(h.runs.locate('counter', { poll: true }), 300);
  assert.ok(during !== undefined, 'a poll waited while the next version was timed');
  assert.equal(during.value?.version, '1.0.0');
  assert.equal(during.value?.current, false);
  // Held between two versions for longer than a poll waits: the poll is answered after BETWEEN_VERSIONS_MS, as nothing runs that moment.
  const held = gate();
  inPlaceHooks.gap = held.wait;
  timing.open();
  await held.reached;
  const t0 = Date.now();
  const late = await h.runs.locate('counter', { poll: true });
  const waited = Date.now() - t0;
  assert.equal(late, undefined);
  assert.ok(waited >= BETWEEN_VERSIONS_MS - 50 && waited < BETWEEN_VERSIONS_MS + 1500, String(waited));
  inPlaceHooks.gap = undefined;
  held.open();
  await eventually(async () => (await h.runs.locate('counter', { poll: true }))?.version === '1.0.1', 'the version on disk to serve');
});

test("a change written to a running draft's files while the draft is held is started only once the draft is released", async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  // Started as the tools start it: inside the draft's own turn, which is where the follower's timer is made.
  const opened = await h.drafts.exclusive('counter', () => h.runs.open('counter'));
  assert.ok(opened.ok && opened.started);
  assert.equal(h.runs.startedWith('counter')?.version, '1.0.0');
  const file = join(drafts, 'counter', 'app.oad.json');
  await h.drafts.exclusive('counter', async () => {
    const definition = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...definition, version: '1.0.1' }));
    // Well beyond the follower's pace: while the draft is held, nothing is started in its place.
    await new Promise((r) => setTimeout(r, 3 * FOLLOW_MS));
    assert.equal(h.runs.startedWith('counter')?.version, '1.0.0');
  });
  await eventually(() => h.runs.startedWith('counter')?.version === '1.0.1', 'the follower to start the version on disk');
  assert.equal(await h.runs.where('counter'), 'here');
});

test('the follower holds the draft with no time of its own to wait for a thread: a timing it makes that finds every thread busy is answered at once, and the change is started by a later look', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  assert.ok((await h.drafts.exclusive('counter', () => h.runs.open('counter'))).ok);
  // What each timing may still wait for a thread, as the operation that holds the draft gives it.
  const store = (h.drafts as unknown as { held: { getStore(): { budget?: { left: number } } | undefined } }).held;
  const left: number[] = [];
  let busy = true;
  const real = h.drafts.timeStart.bind(h.drafts);
  Object.assign(h.drafts, {
    timeStart: async (...a: Parameters<typeof real>) => {
      left.push(store.getStore()?.budget?.left ?? Number.NaN);
      return busy ? 'busy' : real(...a);
    },
  });
  writeVersion(drafts, '1.0.1');
  await eventually(() => left.length >= 2, 'the follower to time the version on disk twice');
  // The follower's own budget: nothing, so that it never spends the wait of a caller that waits for the draft.
  assert.ok(left.every((ms) => ms === 0), left.join(', '));
  busy = false;
  await eventually(() => h.runs.startedWith('counter')?.version === '1.0.1', 'the follower to start the version on disk');
});

test('current is the truth now: while the version on disk waits for a thread, a poll says current false at once, without waiting for the draft or for the follower', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  assert.ok((await h.drafts.exclusive('counter', () => h.runs.open('counter'))).ok);
  // Every timing finds the threads busy, so the version on disk is not started.
  let busy = true;
  timings(h, () => (busy ? 'busy' : undefined));
  writeVersion(drafts, '1.0.1');
  // The draft is held by another operation, as a change that is worked out holds it; the polls are made outside it.
  const release = await hold(h, 'counter');
  const polled = await within(h.road.view('counter', { since: -1 }), 10_000);
  assert.ok(polled !== undefined, 'the poll waited for the draft');
  assert.equal(running(polled).current, false);
  assert.equal(running(polled).version, '1.0.0');
  assert.equal((await within(h.runs.locate('counter', { poll: true }), 10_000))?.current, false);
  await release();
  await new Promise((r) => setTimeout(r, 2 * FOLLOW_MS));
  assert.equal((await h.runs.locate('counter', { poll: true }))?.current, false);
  busy = false;
  await eventually(() => h.runs.startedWith('counter')?.version === '1.0.1', 'the follower to start the version on disk');
  assert.equal((await h.runs.locate('counter', { poll: true }))?.current, true);
});

test('a version whose checks could not be timed in time is timed again by the follower after 5 seconds and then after 30, and the record says why it does not run until it does', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  await createDraft(h.drafts, 'counter', counter());
  assert.ok((await h.drafts.exclusive('counter', () => h.runs.open('counter'))).ok);
  let late = true;
  const count = timings(h, () => (late ? 'not-in-time' : undefined));
  writeVersion(drafts, '1.0.1');
  await eventually(() => count.asked === 1, 'the follower to time the version on disk');
  await eventually(async () => (await h.runs.owners.read('counter'))?.held !== undefined, 'the record to say why it does not run');
  const record = (await h.runs.owners.read('counter'))!;
  assert.deepEqual(record.held, { state: 'not-in-time', words: slowWords('not-in-time', MAX_START_CHECK_MS) });
  const first = Date.now();
  // Not timed again at each look, as a timing that got no thread is.
  await new Promise((r) => setTimeout(r, 3 * FOLLOW_MS));
  assert.equal(count.asked, 1);
  await eventually(() => count.asked === 2, 'the version to be timed again');
  assert.ok(Date.now() - first >= NOT_IN_TIME_AGAIN_MS[0]! - FOLLOW_MS);
  // The next try is 30 seconds on, so the follower leaves it meanwhile.
  await new Promise((r) => setTimeout(r, NOT_IN_TIME_AGAIN_MS[0]! + 2 * FOLLOW_MS));
  assert.equal(count.asked, 2);
  assert.equal(h.runs.startedWith('counter')?.version, '1.0.0');
  // An open asks for it at once; once it runs, the record holds no reason.
  late = false;
  const opened = await h.drafts.exclusive('counter', () => h.runs.open('counter'));
  assert.ok(opened.ok && opened.current, JSON.stringify(opened));
  assert.equal(h.runs.startedWith('counter')?.version, '1.0.1');
  assert.equal('held' in (await h.runs.owners.read('counter'))!, false);
});

test('a start in place that was under way when its draft was closed to make room does not bring it back: what it started is closed, and nothing else is closed for it', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts, { maxRunning: 2 });
  for (const n of ['a', 'b', 'c']) await createDraft(h.drafts, n, counter({ id: `com.example.${n}` }));
  const a = await h.drafts.exclusive('a', () => h.runs.open('a'));
  assert.ok(a.ok);
  assert.ok((await h.drafts.exclusive('b', () => h.runs.open('b'))).ok);
  assert.ok((await h.drafts.exclusive('c', () => h.runs.timeForStart('c'))).ok);
  // The follower's start in place of "a" waits after its timing until "a" is being closed, and that close takes a while.
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let gated = false;
  const real = h.drafts.timeStart.bind(h.drafts);
  Object.assign(h.drafts, {
    timeStart: async (...args: Parameters<typeof real>) => {
      const timed = await real(...args);
      if (args[0] === 'a') {
        gated = true;
        await gate;
      }
      return timed;
    },
  });
  const runA = (h.runs as unknown as { runs: Map<string, { running: { close(): Promise<void> } }> }).runs.get('a')!;
  const close = runA.running.close.bind(runA.running);
  runA.running.close = async () => {
    open();
    await new Promise((r) => setTimeout(r, 600));
    return close();
  };
  writeVersion(drafts, '1.0.1', 'a');
  await eventually(() => gated, 'the start in place of "a" to wait at the gate');
  const c = await h.drafts.exclusive('c', () => h.runs.open('c'));
  assert.ok(c.ok && c.started);
  assert.deepEqual(c.stopped, ['a']);
  await new Promise((r) => setTimeout(r, 3 * FOLLOW_MS));
  assert.deepEqual(h.runs.running().sort(), ['b', 'c']);
  assert.equal(await statusAt(a.url), 0);
  assert.equal(await h.runs.owners.read('a'), undefined);
});

test('the process that runs an app always comes to have its record: one that could not be written at the start, or whose files could not be read then, is written by the follower, and the app is followed from the start', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts);
  for (const n of ['a', 'b']) await createDraft(h.drafts, n, counter({ id: `com.example.${n}` }));
  // The proof of its own address does not answer in time once, as on a machine under load.
  const recordFor = h.runs.owners.recordFor.bind(h.runs.owners);
  let failProof = 1;
  Object.assign(h.runs.owners, { recordFor: async (...a: Parameters<typeof recordFor>) => (failProof-- > 0 ? undefined : recordFor(...a)) });
  assert.ok((await h.drafts.exclusive('a', () => h.runs.open('a'))).ok);
  assert.equal(await h.runs.owners.read('a'), undefined);
  await eventually(async () => (await h.runs.owners.read('a')) !== undefined, 'the follower to write the record');
  assert.equal((await h.runs.locate('a'))?.current, true);
  // The digests of the files cannot be read as it starts.
  const digests = h.runs.owners.digests.bind(h.runs.owners);
  let unreadable = true;
  Object.assign(h.runs.owners, { digests: async (name: string) => (unreadable && name === 'b' ? undefined : digests(name)) });
  const b = await h.drafts.exclusive('b', () => h.runs.open('b'));
  assert.ok(b.ok && b.started);
  await new Promise((r) => setTimeout(r, 2 * FOLLOW_MS));
  assert.equal(await h.runs.owners.read('b'), undefined);
  unreadable = false;
  await eventually(async () => (await h.runs.owners.read('b')) !== undefined, 'the follower to write the record once the files can be read');
  assert.equal((await h.runs.locate('b'))?.current, true);
  writeVersion(drafts, '1.0.1', 'b');
  await eventually(() => h.runs.startedWith('b')?.version === '1.0.1', 'the follower to start the version on disk');
});
