/**
 * A look that reaches its time limit while it does the acts it was given
 * says how many were done, which was under way and how many were not tried,
 * what it shows of the screens it read for each value of `show`, and what to
 * do to have every act done. The moment the look stops is set by the test,
 * not by the speed of the computer: the look's thread is held at the start
 * of an act until its time is up, or a stand-in thread posts screens and
 * never ends.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLook, timeUpWords } from '../src/look-run.ts';
import { lookInThread } from '../src/look-thread.ts';
import { MAX_TIMEOUT_MS } from '../src/look.ts';
import { CORE, NOW, leftovers, resources, writeApp } from './look-fixtures.ts';

const ENTRY = new URL('./look-thread-entry.ts', import.meta.url);
const ADVICE = `to have every act done, give fewer acts in one look, or a higher timeoutMs (at most ${MAX_TIMEOUT_MS})`;

test('the words for each place a walk can stop at, and each value of show', () => {
  const walk = (started: number, done: number, todo = 10, given = 10) => ({ given, todo, started, done });
  const at = (w: ReturnType<typeof walk> | undefined, show: 'all' | 'last', screens: number, timeoutMs = 8000) => timeUpWords({ timeoutMs, ended: 'stopped', screens, show, ...(w === undefined ? {} : { walk: w }) });
  assert.equal(at(walk(3, 2), 'all', 3), `the look reached its time limit of 8000 ms and stopped after 2 of the 10 acts given, during act 3, so the last 7 acts were not tried; it shows the 3 screens it read by then; ${ADVICE}`);
  assert.equal(at(walk(3, 2), 'last', 3), `the look reached its time limit of 8000 ms and stopped after 2 of the 10 acts given, during act 3, so the last 7 acts were not tried; it read 3 screens by then, and with show "last" it prints only the last of them whole; ${ADVICE}`);
  assert.equal(at(walk(0, 0), 'all', 1), `the look reached its time limit of 8000 ms and stopped before the first of the 10 acts given, so none was tried; it shows the 1 screen it read by then; ${ADVICE}`);
  assert.equal(at(walk(0, 0), 'all', 0), `the look reached its time limit of 8000 ms and stopped before the first of the 10 acts given, so none was tried; it read no screen by then; ${ADVICE}`);
  assert.equal(at(walk(10, 9), 'last', 10), `the look reached its time limit of 8000 ms and stopped after 9 of the 10 acts given, during act 10; it read 10 screens by then, and with show "last" it prints only the last of them whole; ${ADVICE}`);
  assert.equal(at(walk(9, 9, 9, 9), 'all', 10), 'the look reached its time limit of 8000 ms and stopped once all the 9 acts given were done; it shows the 10 screens it read by then');
  assert.equal(at(walk(1, 1, 1, 1), 'last', 2), 'the look reached its time limit of 8000 ms and stopped once the act given was done; it read 2 screens by then, and with show "last" it prints only the last of them whole');
  assert.equal(
    at(walk(5, 4, 20, 50), 'all', 5, MAX_TIMEOUT_MS),
    `the look reached its time limit of ${MAX_TIMEOUT_MS} ms and stopped after 4 of the 20 acts it does of the 50 given, during act 5, so the last 15 acts were not tried; it shows the 5 screens it read by then; to have every act done, give fewer acts in one look (timeoutMs is at its most, ${MAX_TIMEOUT_MS})`,
  );
  assert.equal(at(undefined, 'last', 4), 'the look reached its time limit of 8000 ms and stopped; it read 4 screens by then, and with show "last" it prints only the last of them whole');
});

test('a look stopped by its caller while its thread is held: the acts after the last screen it posted, for each value of show', async () => {
  for (const show of ['all', 'last'] as const) {
    const startedAt = Date.now();
    const r = await lookInThread({ data: { source: { definition: 'acts' }, options: {}, endsAt: startedAt + 1000 }, timeoutMs: 1000, startedAt, notes: [], show }, ENTRY);
    assert.equal(r.ok, true);
    assert.equal(r.screens.length, 3);
    const screens = show === 'all' ? 'it shows the 3 screens it read by then' : 'it read 3 screens by then, and with show "last" it prints only the last of them whole';
    assert.deepEqual(r.notes, [`the look reached its time limit of 1000 ms and was stopped after 2 of the 10 acts given, during act 3, so the last 7 acts were not tried; ${screens}; ${ADVICE}`]);
  }
});

/** An app with a button that counts and one that runs a code module that never returns. */
function app(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.slow-acts',
    version: '1.0.0',
    meta: { name: 'Slow acts', description: 'One of its buttons never finishes.' },
    uses: { catalogs: { core: CORE } },
    grants: { spinning: { code: 'spin', reason: 'Runs a module that never ends.' } },
    code: { spin: { description: 'Never returns.', runtime: 'js', input: {}, output: 'integer', source: 'export default function () { for (;;) {} }', limits: { timeMs: 10000 } } },
    state: { n: { type: 'integer', initial: 0, description: 'Counts.' }, spun: { type: 'integer', initial: 0, description: 'What the module gave.' } },
    actions: {
      count: { description: 'Count one.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
      spin: { description: 'Run the module that never ends.', steps: [{ code: 'spin', with: {}, as: 'r' }, { set: 'state.spun', to: '=r' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Slow acts',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:button', props: { label: 'Count' }, on: { press: { run: 'count' } } },
                { control: 'core:button', props: { label: 'Spin' }, on: { press: { run: 'spin' } } },
              ],
            },
          },
        },
      },
    },
  };
}

/** Holds this thread, timers and all, for `ms`. */
function hold(ms: number): void {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

test('a look whose time runs out at its third act says how many were done, which was under way and how many were not tried, for each value of show', async (t) => {
  const path = writeApp(t, app());
  const before = resources();
  for (const show of ['all', 'last'] as const) {
    // The look keeps a second of its ten for taking the host down: its own time ends nine seconds after it starts. Held at the
    // start of the third act (a press of a module that never returns) until then, it finds its time up at the first wait of
    // that act, or, when that wait was set on the clock as it stood before the hold, at the first wait of the next.
    const timeoutMs = 10_000;
    const endsAt = Date.now() + timeoutMs;
    const acts = [{ press: 'Count' }, { press: 'Count' }, { press: 'Spin' }, ...Array.from({ length: 7 }, () => ({ press: 'Count' }))];
    const r = await runLook({ definition: path }, { now: NOW, timeoutMs, show, acts }, { endsAt, step: (name) => (name === 'act 3' ? hold(endsAt - 1000 - Date.now() + 200) : undefined) });
    assert.equal(r.ok, true, r.failure);
    const done = r.screens.length - 1;
    assert.ok(done === 2 || done === 3, r.screens.map((s) => s.after).join(', '));
    const screens = show === 'all' ? `it shows the ${done + 1} screens it read by then` : `it read ${done + 1} screens by then, and with show "last" it prints only the last of them whole`;
    const note = `the look reached its time limit of ${timeoutMs} ms and stopped after ${done} of the 10 acts given, during act ${done + 1}, so the last ${9 - done} acts were not tried; ${screens}; ${ADVICE}`;
    assert.ok(r.notes.includes(note), r.notes.join('\n'));
  }
  assert.deepEqual(await leftovers(before), []);
});
