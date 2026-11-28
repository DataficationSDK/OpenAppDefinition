/**
 * A look reaches nothing real and leaves nothing behind: the web fails as
 * unreachable without a request being made, a notification, a wake-up and a
 * file to choose stay inside the look, and a look that fails half way or
 * runs out of time is taken down like any other.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { look } from '../src/look.ts';
import { runLook } from '../src/look-run.ts';
import { NOW, SHORTEST_LIMIT_MS, here, leftovers, limitFor, listing, resources, safetyApp, startingMs, stuckApp, writeApp } from './look-fixtures.ts';

/** A stand-in for the network that records every request it is given and answers none. */
function recorder(): { calls: string[]; fetch: (input: unknown) => Promise<never> } {
  const calls: string[] = [];
  return {
    calls,
    fetch: (input: unknown) => {
      calls.push(String(input));
      return Promise.reject(new Error('recorded, not sent'));
    },
  };
}

function screenText(r: { screens: { text: string }[] }, i: number): string {
  return r.screens[i]?.text ?? '';
}

test('an app that asks for the web and calls it: the call fails as unreachable and no request is made', async (t) => {
  const path = writeApp(t, safetyApp());
  const before = resources();
  const files = listing(dirname(path));
  const global = recorder();
  const original = globalThis.fetch;
  globalThis.fetch = global.fetch as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const given = recorder();
  const r = await runLook({ definition: path }, { now: NOW, acts: [{ press: 'Fetch' }] }, { fetch: given.fetch });
  globalThis.fetch = original;
  assert.equal(r.ok, true);
  // Optional requests are asked when an act first needs one; pressing Fetch needs none of them.
  assert.deepEqual(r.asked.map((a) => [a.key, a.answer]), [['weather', 'allowed'], ['tellMe', 'not asked'], ['wakeMe', 'not asked'], ['myFiles', 'not asked']]);
  assert.match(screenText(r, 1), /web: web\.get failed: the service could not be reached/);
  assert.deepEqual(given.calls, [], 'the provider was never given a request');
  assert.deepEqual(global.calls, [], 'nothing reached the platform fetch');
  assert.ok(r.notes.includes('web reaches a service the sample document does not answer for, so every call to it fails as unreachable'));
  assert.ok(r.notes.includes('web.get was called and failed as unreachable, since the sample document does not answer for it'));
  assert.deepEqual(await leftovers(before), []);
  assert.deepEqual(listing(dirname(path)), files, 'nothing was written beside the definition');
  assert.equal(existsSync(join(process.cwd(), '.oad')), false, 'no data directory was made');
});

test('a notification, a wake-up and a file to choose stay inside the look', async (t) => {
  const path = writeApp(t, safetyApp());
  const before = resources();
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Notify' }, { press: 'Remind' }, { press: 'Choose' }] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], []]);
  assert.match(screenText(r, 1), /"notified"/);
  assert.match(screenText(r, 2), /"reminder set"/);
  assert.match(screenText(r, 3), /"chose 0"/, 'choosing a file was answered as cancelled');
  assert.ok(r.notes.includes('the app sent a notification titled "Done"'), r.notes.join('\n'));
  assert.ok(r.notes.includes('a look keeps the notification in memory, and nobody received it'));
  assert.ok(r.notes.includes('1 wake-up was set when the look ended; the clock moves only by a wait act, such as { "wait": "P1D" }'), r.notes.join('\n'));
  assert.ok(r.notes.includes('the app asked the person to choose files; a look answers every such step as cancelled'));
  assert.deepEqual(await leftovers(before), []);
});

test('a look that fails half way says so, keeps what it saw and leaves nothing behind', async (t) => {
  const path = writeApp(t, safetyApp());
  const before = resources();
  const r = await runLook(
    { definition: path },
    { now: NOW, acts: [{ press: 'Notify' }, { press: 'Remind' }, { press: 'Choose' }] },
    {
      step: (name) => {
        if (name === 'act 2') throw new Error('stopped on purpose');
      },
    },
  );
  assert.equal(r.ok, true);
  assert.equal(r.screens.length, 2, 'the opened screen and the first act');
  assert.ok(r.notes.includes('the look stopped because something went wrong: stopped on purpose'));
  assert.deepEqual(await leftovers(before), []);

  const early = await runLook({ definition: path }, { now: NOW }, {
    step: (name) => {
      if (name === 'loaded') throw new Error('stopped before opening');
    },
  });
  assert.equal(early.ok, false);
  assert.equal(early.failure, 'The look could not open the app: stopped before opening');
  assert.deepEqual(await leftovers(before), []);
});

test('a look cut by its time limit ends with a note that says so, and leaves nothing behind', async (t) => {
  // The module runs for ever (its own limit is ten seconds), so a look of six seconds, or of up to nine on a computer
  // slow to start a look, cannot see it end. The limit leaves the app time to open before the first press, whose share
  // of the time is a quarter of what is left once a second is kept to take the host down.
  const limit = limitFor(await startingMs(t), 6000, 4, 9000);
  const share = Math.floor((limit - 1000) / 4);
  const path = writeApp(t, stuckApp());
  const before = resources();
  const started = Date.now();
  const r = await look({ definition: path }, { now: NOW, timeoutMs: limit, acts: Array.from({ length: 8 }, () => ({ press: 'Spin' })) });
  assert.ok(Date.now() - started < 40_000, 'the look ended long before the module would have');
  assert.equal(r.ok, true);
  assert.ok(r.notes.some((n) => n.startsWith(`the look reached its time limit of ${limit} ms and`)), r.notes.join('\n'));
  assert.ok(r.notes.includes(`the app had not come to rest ${share} ms after press "Spin"; the screen shows it as it was then`), r.notes.join('\n'));
  // Each press waits its share of the time for an answer that never comes, so eight cannot fit in what is left.
  assert.ok(r.screens.length >= 1 && r.screens.length < 9, 'not every act was done');
  assert.doesNotMatch(r.screens.map((s) => s.text).join('\n'), /spun [1-9]/, 'the module never returned');
  assert.deepEqual(await leftovers(before), []);
});

test('a look that runs out of time before the app opens says the app did not open', async (t) => {
  const definition = stuckApp();
  // The module runs as the app opens.
  (definition['rules'] as Record<string, unknown>)['onOpen'] = { description: 'Spins as the app opens.', when: { lifecycle: 'open' }, do: [{ run: 'spin' }] };
  const path = writeApp(t, definition);
  // The shortest limit, or three times what starting a look takes on a computer slow to start one.
  const limit = limitFor(await startingMs(t), SHORTEST_LIMIT_MS);
  const before = resources();
  const r = await look({ definition: path }, { now: NOW, timeoutMs: limit });
  assert.equal(r.ok, false);
  // The look's thread was ready long before the limit, so the failure says how much of it starting took, and the rest is the app's.
  const words = new RegExp(`^The app did not open within the time limit of ${limit} ms; starting the look took (\\d+) ms of it\\.$`).exec(r.failure ?? '');
  assert.ok(words !== null, r.failure);
  assert.ok(Number(words[1]) < limit, r.failure);
  assert.ok(r.notes.includes(`the look reached its time limit of ${limit} ms and stopped before the app had opened; starting the look took ${words[1]} ms of it`), r.notes.join('\n'));
  assert.deepEqual(await leftovers(before), []);
});

test('after looks that call the web, notify, remind, choose, fail half way and run out of time, the process is free to exit', async (t) => {
  const safety = writeApp(t, safetyApp());
  const stuck = writeApp(t, stuckApp());
  const child = join(here, 'look-exit-child.ts');
  const started = Date.now();
  const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    // A process that still held a timer, a worker or a socket would not exit, and would be killed after a minute.
    const p = execFile(process.execPath, [child, safety, stuck], { timeout: 60_000, env: process.env }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : null, stdout, stderr });
    });
    p.stdin?.end();
  });
  assert.equal(out.code, 0, out.stderr);
  assert.ok(Date.now() - started < 40_000, 'the child exited on its own');
  assert.deepEqual(JSON.parse(out.stdout), { safety: true, failed: true, timed: true });
});

test('an optional request is asked when an act first needs it, as the reference host asks one person', async (t) => {
  const path = writeApp(t, safetyApp());
  const opened = await look({ definition: path }, { now: NOW });
  assert.deepEqual(opened.asked.map((a) => [a.key, a.required, a.answer]), [['weather', true, 'allowed'], ['tellMe', false, 'not asked'], ['wakeMe', false, 'not asked'], ['myFiles', true, 'not asked']]);
  assert.ok(opened.asked.find((a) => a.key === 'tellMe')!.text.includes('Tells you when it is done.'), 'a request not asked yet is still worded as the sheet words it');
  const notified = await look({ definition: path }, { now: NOW, acts: [{ press: 'Notify' }] });
  assert.deepEqual(notified.asked.map((a) => [a.key, a.answer]), [['weather', 'allowed'], ['tellMe', 'allowed'], ['wakeMe', 'not asked'], ['myFiles', 'not asked']]);
  assert.match(notified.screens[1]!.text, /"notified"/);
  const declined = await look({ definition: path }, { now: NOW, decline: ['tellMe'], acts: [{ press: 'Notify' }] });
  assert.deepEqual(declined.asked.map((a) => [a.key, a.answer]), [['weather', 'allowed'], ['tellMe', 'declined'], ['wakeMe', 'not asked'], ['myFiles', 'not asked']]);
  assert.doesNotMatch(declined.screens[1]!.text, /"notified"/, 'the call the declined request would cover did not run');
  const atOnce = await look({ definition: path }, { now: NOW, allowOptional: 'at once' });
  assert.deepEqual(atOnce.asked.map((a) => [a.key, a.answer]), [['weather', 'allowed'], ['tellMe', 'allowed'], ['wakeMe', 'allowed'], ['myFiles', 'not asked']]);
  const wrong = await look({ definition: path }, { now: NOW, allowOptional: 'later' as never });
  assert.equal(wrong.failure, 'The look could not start: allowOptional must be "when needed" or "at once".');
});
