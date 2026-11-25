/**
 * A start in place that is slow, seen by the chat's page from the process
 * that does not run the app. The page shows the app as paused once two
 * answers in a row, `PAUSE_CHECK_MS` apart, say it is asleep, and then asks
 * only every `ASLEEP_POLL_MS`; so an app that is being started again must
 * never be answered as asleep while that start is quicker than a poll waits
 * (`BETWEEN_VERSIONS_MS`). Here the page's questions are asked far more often
 * than the page asks them, so that every moment of the start is looked at.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ViewAnswer, RoadRefusal } from '../src/app-road.ts';
import { BETWEEN_VERSIONS_MS } from '../src/server-runs.ts';
import { AGENT, counter, tempRoot } from './drafts-fixtures.ts';
import { slowToOpenApp } from './look-fixtures.ts';
import { HELLO, inThisProcess, running, serverProcess, textsOf } from './server-owner-helpers.ts';
import type { Here } from './server-owner-helpers.ts';

interface Asked {
  answer: ViewAnswer | RoadRefusal;
  ms: number;
}

/** Asks for the app as a poll of the page does, every `everyMs`, until `done` holds for an answer; every answer is kept. */
async function askUntil(u: Here, name: string, done: (a: ViewAnswer | RoadRefusal) => boolean, everyMs = 50, ms = 60_000): Promise<Asked[]> {
  const asked: Asked[] = [];
  const end = Date.now() + ms;
  for (;;) {
    const at = Date.now();
    const answer = await u.road.view(name, { since: -1 });
    asked.push({ answer, ms: Date.now() - at });
    if (done(answer)) return asked;
    if (Date.now() > end) throw new Error(`waited ${ms} ms; the last answer: ${JSON.stringify(answer).slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/**
 * No answer says asleep while the start is quicker than a poll waits, which on a quiet machine it is. On a machine
 * busy enough to make the start itself slower than that, a poll may be told so, but only after it waited the whole bound.
 */
function saidAsleepOnlyAfterWaiting(asked: Asked[]): void {
  for (const a of asked) if (a.answer.ok && a.answer.state === 'asleep') assert.ok(a.ms >= BETWEEN_VERSIONS_MS - 100, `answered asleep after ${a.ms} ms while the app was started again`);
}

/** Changes the text of the counter's first line, here, as a model's change does; the process that runs the app starts it in place. */
async function changeHere(u: Here, value: string): Promise<void> {
  await u.drafts.exclusive('counter', async () => {
    const changed = await u.drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/0/props/value', value }], intent: 'Say it another way', by: AGENT });
    assert.ok(changed.ok, changed.ok ? '' : changed.message);
    await u.runs.replace('counter');
  });
}

test('a start in place held between the two versions for half the time a poll waits: the page in the process that does not run the app is not told it is asleep while the start is quicker than a poll waits', async (t) => {
  const { drafts } = tempRoot(t);
  const gapMs = BETWEEN_VERSIONS_MS / 2;
  const m = await serverProcess(t, drafts, { gapMs });
  assert.equal((await m.call('create_app', { name: 'counter', definition: counter(), intent: 'Count presses' })).isError, false);
  const u = await inThisProcess(t, drafts);
  let epoch = running(await u.road.view('counter', { since: -1, message: HELLO })).epoch;
  for (const word of ['Total', 'Sum']) {
    // The page asks all the while the change is made and started.
    const asking = askUntil(u, 'counter', (a) => a.ok && a.state === 'running' && a.epoch !== epoch);
    await changeHere(u, `=\`${word} \${state.count}\``);
    const asked = await asking;
    saidAsleepOnlyAfterWaiting(asked);
    const last = running(asked.at(-1)!.answer);
    assert.match(textsOf(last.tree), new RegExp(`${word} 0`));
    // A question asked while the app was between its two versions waited for the next to serve, and was not answered at once.
    assert.ok(asked.some((a) => a.ms >= gapMs / 3), `no question was asked while the start was held: ${asked.map((a) => a.ms).join(' ')}`);
    epoch = last.epoch;
  }
});

test('a change of an app that is slow to open, run by another process: the page in this process is never told it is asleep while the new version starts', async (t) => {
  const { drafts } = tempRoot(t);
  const m = await serverProcess(t, drafts);
  const definition = slowToOpenApp(3);
  assert.equal((await m.call('create_app', { name: 'slow', definition, intent: 'Work out values as it opens' })).isError, false);
  const u = await inThisProcess(t, drafts);
  const before = running(await u.road.view('slow', { since: -1, message: HELLO }));
  // The new version runs; on a machine busy enough that its checks take longer than a start allows, it is held back instead, and the version before goes on.
  const asking = askUntil(u, 'slow', (a) => a.ok && a.state === 'running' && (a.epoch !== before.epoch || a.current === false));
  await u.drafts.exclusive('slow', async () => {
    const changed = await u.drafts.changeDraft({ name: 'slow', patch: [{ op: 'replace', path: '/meta/name', value: 'Slow to open again' }], intent: 'Rename', by: AGENT });
    assert.ok(changed.ok, changed.ok ? '' : changed.message);
    await u.runs.replace('slow');
  });
  const asked = await asking;
  saidAsleepOnlyAfterWaiting(asked);
});

test('a start in place held between the two versions for longer than a poll waits: the poll is answered asleep after BETWEEN_VERSIONS_MS, not at once, and the next version is then found', async (t) => {
  const { drafts } = tempRoot(t);
  const gapMs = 2 * BETWEEN_VERSIONS_MS + 1000;
  const m = await serverProcess(t, drafts, { gapMs });
  assert.equal((await m.call('create_app', { name: 'counter', definition: counter(), intent: 'Count presses' })).isError, false);
  const u = await inThisProcess(t, drafts);
  const before = running(await u.road.view('counter', { since: -1, message: HELLO }));
  const asking = askUntil(u, 'counter', (a) => a.ok && a.state === 'running' && a.epoch !== before.epoch);
  await changeHere(u, '=`Total ${state.count}`');
  const asked = await asking;
  const slept = asked.filter((a) => a.answer.ok && a.answer.state === 'asleep');
  assert.ok(slept.length > 0, 'the start was held for longer than a poll waits');
  for (const a of slept) assert.ok(a.ms >= BETWEEN_VERSIONS_MS - 100, `answered asleep after ${a.ms} ms`);
  assert.match(textsOf(running(asked.at(-1)!.answer).tree), /Total 0/);
});
