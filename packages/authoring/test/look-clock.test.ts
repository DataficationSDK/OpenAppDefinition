/**
 * A look says what it could not show: the clock of a look does not move, so
 * one note tells of the timed steps, schedules and wake-ups still waiting
 * when it ends, and a note tells of the work the runtime stopped at one of
 * its own bounds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

function timedApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-timed',
    version: '1.0.0',
    meta: { name: 'Timed', description: 'Waits on the clock.' },
    uses: { catalogs: { core: CORE } },
    grants: { slow: { code: 'slow', reason: 'Runs a module that takes too long.' } },
    code: { slow: { description: 'Never returns in time.', runtime: 'js', input: {}, output: 'integer', source: 'export default function () { for (;;) {} }', limits: { timeMs: 100 } } },
    state: { n: { type: 'integer', initial: 0, description: 'Counts.' }, line: { type: 'string', initial: 'idle', description: 'What happened.' } },
    actions: {
      start: { description: 'Start waiting.', steps: [{ send: 'go', to: 'wait' }] },
      slow: { description: 'Run the slow module.', steps: [{ code: 'slow', with: {}, as: 'r', onError: [{ set: 'state.line', to: '=error.code' }] }] },
    },
    rules: { hourly: { description: 'Counts every hour.', when: { every: 'PT1H' }, do: [{ set: 'state.n', to: '=state.n + 1' }] } },
    flows: { wait: { description: 'Waits an hour.', initial: 'idle', states: { idle: { on: { go: { to: 'waiting' } } }, waiting: { after: { PT1H: { to: 'done' } } }, done: { final: true } } } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Timed',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=state.line' } },
                { control: 'core:button', props: { label: 'Start' }, on: { press: { run: 'start' } } },
                { control: 'core:button', props: { label: 'Slow' }, on: { press: { run: 'slow' } } },
              ],
            },
          },
        },
      },
    },
  };
}

test('what waits on the clock when the look ends is told in one note', async (t) => {
  const path = writeApp(t, timedApp());
  const opened = await look({ definition: path }, { now: NOW });
  assert.ok(opened.notes.includes('1 schedule falls due later when the look ended; the clock moves only by a wait act, such as { "wait": "P1D" }'), opened.notes.join('\n'));
  const started = await look({ definition: path }, { now: NOW, acts: [{ press: 'Start' }] });
  assert.ok(started.notes.includes('1 timed step is waiting and 1 schedule falls due later when the look ended; the clock moves only by a wait act, such as { "wait": "P1D" }'), started.notes.join('\n'));
  assert.equal(started.notes.filter((n) => n.includes('the clock moves only by a wait act')).length, 1);
});

test('a code module the runtime stopped at its bound is told in a note', async (t) => {
  const path = writeApp(t, timedApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Slow' }] });
  assert.equal(r.ok, true, r.failure);
  assert.match(r.screens[1]!.text, /"code\.limit"/, r.screens[1]!.text);
  assert.ok(r.notes.some((n) => n.startsWith('the runtime stopped a code module at its time or memory bound (code.limit): ')), r.notes.join('\n'));
});

test('the head gives the look\'s clock at the start, and says only a wait act moves it', async (t) => {
  const path = writeApp(t, timedApp());
  const r = await look({ definition: path }, { now: '2026-11-24T09:00:00+01:00', acts: [{ wait: 'PT2H' }] });
  assert.equal(r.clock, '2026-11-24T08:00:00Z');
  const lines = lookText(r).split('\n');
  assert.equal(lines[3], 'clock: 2026-11-24T08:00:00Z, time zone UTC, moved only by a wait act');
  assert.match(lines[2]!, /^looking as: /);
  assert.equal(r.screens[1]!.after, 'wait PT2H, to 2026-11-24T10:00:00Z', 'the start stays in the head; the screen says where the clock went');
});

/** A button that sets four wakes, a day apart, from the next day on. */
function wakesApp(): Record<string, unknown> {
  const wake = (key: string, days: number): Record<string, unknown> => ({ call: 'clock.wakeAt', with: { key, at: `=atTime(addDays(env.today, ${days}), '08:00')` }, onError: [] });
  return {
    oad: '0.2',
    id: 'com.example.look-wakes',
    version: '1.0.0',
    meta: { name: 'Wakes', description: 'Sets wakes.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { clock: { contract: 'core:scheduler', description: 'Wakes the app at a time.' } },
    grants: { wakeUp: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Wakes the app at a time.', required: false } },
    state: { n: { type: 'integer', initial: 0, scope: 'shared', description: 'Wakes come.' } },
    actions: { remind: { description: 'Sets the wakes.', steps: [wake('first', 1), wake('second', 2), wake('third', 3), wake('fourth', 4)] } },
    rules: { woke: { description: 'Counts the wakes.', when: { event: 'clock.wake' }, do: [{ set: 'state.n', to: '=state.n + 1' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Wakes', body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: '=`woke ${state.n}`' } }, { control: 'core:button', props: { label: 'Remind me' }, on: { press: { run: 'remind' } } }] } } } } },
  };
}

test('the head names the time zone, and a screen after a wait says the next wakes still pending', async (t) => {
  const r = await look({ definition: writeApp(t, wakesApp()) }, { now: '2026-11-24T09:00:00Z', acts: [{ press: 'Remind me' }, { wait: 'PT1H' }, { wait: 'P2D' }, { wait: 'P3D' }] });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  const pending = (i: number): string[] => r.screens[i]!.text.split('\n').filter((l) => l.startsWith('wakes pending: '));
  assert.deepEqual(pending(1), [], 'only a screen after a wait says it');
  assert.deepEqual(pending(2), ['wakes pending: "first" at 2026-11-25T08:00:00Z, "second" at 2026-11-26T08:00:00Z, "third" at 2026-11-27T08:00:00Z, and 1 more']);
  assert.deepEqual(pending(3), ['wakes pending: "third" at 2026-11-27T08:00:00Z, "fourth" at 2026-11-28T08:00:00Z']);
  assert.deepEqual(pending(4), ['wakes pending: none']);
  assert.match(lookText(r), /\nclock: 2026-11-24T09:00:00Z, time zone UTC, moved only by a wait act\n/);
});
