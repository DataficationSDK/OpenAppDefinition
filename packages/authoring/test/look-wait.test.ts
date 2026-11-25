/**
 * A `wait` act moves the look's clock forward, with nobody at a screen, and
 * lets what falls due in between happen in order, as the reference host
 * would: what runs only while someone has the app open waits until the
 * person is back, and what the app may run unattended runs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { runLook } from '../src/look-run.ts';
import { CORE, NOW, here, writeApp } from './look-fixtures.ts';

const HABITS = join(here, 'look-apps', 'habits', 'app.oad.json');

test('habit tracker: ticked on three days across two waits, the habit counts three days in a row', async () => {
  const acts: LookAct[] = [{ press: 'Add a habit' }, { set: 'Habit', value: 'Walk' }, { press: 'Add' }, { press: 'Done today' }, { wait: 'P1D' }, { press: 'Done today' }, { wait: 'P1D' }, { press: 'Done today' }, { wait: 'P2D' }];
  const r = await look({ definition: HABITS }, { now: NOW, acts });
  assert.equal(r.ok, true, lookText(r));
  const streak = r.screens.map((s) => /"(\d+ days? in a row)"/.exec(s.text)?.[1]);
  assert.deepEqual(streak.slice(4), ['1 day in a row', '1 day in a row', '2 days in a row', '2 days in a row', '3 days in a row', '0 days in a row']);
  assert.equal(r.screens[5]!.after, 'wait P1D, to 2026-11-14T12:00:00Z');
  assert.equal(r.screens[9]!.after, 'wait P2D, to 2026-11-17T12:00:00Z');
  assert.deepEqual(r.screens.flatMap((s) => s.problems), []);
  const again = await look({ definition: HABITS }, { now: NOW, acts });
  assert.equal(lookText(again), lookText(r), 'the same look with the same now gives the same text');
});

/** A count that a schedule moves on, with or without a permission to run unattended, and a flow with a timed step. */
function dailyApp(options: { background: boolean; every?: string; code?: boolean }): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-daily',
    version: '1.0.0',
    meta: { name: 'Daily', description: 'Counts days.' },
    uses: { catalogs: { core: CORE } },
    ...(options.background
      ? {
          capabilities: { clock: { contract: 'core:scheduler', description: 'Runs the app while it is closed.' } },
          grants: { unattended: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Counts the days while the app is closed.' } },
        }
      : {}),
    ...(options.code === true
      ? {
          grants: { ...(options.background ? { unattended: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Counts the days while the app is closed.' } } : {}), spinning: { code: 'spin', reason: 'Runs a slow module.' } },
          code: { spin: { description: 'Never returns.', runtime: 'js', input: {}, output: 'integer', source: 'export default function () { for (;;) {} }', limits: { timeMs: 10000 } } },
        }
      : {}),
    state: {
      n: { type: 'integer', initial: 0, scope: 'shared', description: 'Days counted.' },
    },
    rules: {
      tick: {
        description: 'Counts a day.',
        when: { every: options.every ?? 'P1D' },
        do: options.code === true ? [{ code: 'spin', with: {}, as: 'r' }] : [{ set: 'state.n', to: '=state.n + 1' }],
      },
    },
    flows: {
      door: {
        description: 'A door that closes by itself.',
        initial: 'open',
        states: { open: { after: { PT2H: { to: 'closed' } } }, closed: {} },
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: { home: { title: 'Daily', body: { control: 'core:text', props: { value: '=`count ${state.n}, door ${flows.door.state}, today ${env.today}`' } } } },
      },
    },
  };
}

test('with a permission to run unattended, a daily schedule runs each day of a wait, in order', async (t) => {
  const r = await look({ definition: writeApp(t, dailyApp({ background: true })) }, { now: NOW, acts: [{ wait: 'P1W' }, { wait: 'PT1H' }] });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
  assert.match(r.screens[0]!.text, /"count 0, door open, today 2026-11-13"/);
  // Seven days run unattended, on behalf of the owner, who is the person of this look. Coming back, the owner's session takes up the
  // schedule where the app left it, so a day that already ran for them does not run again.
  assert.match(r.screens[1]!.text, /"count 7, door closed, today 2026-11-20"/, r.screens[1]!.text);
  assert.ok(!r.notes.some((n) => n.startsWith('nobody is at a screen')), r.notes.join('\n'));
  assert.ok(r.notes.some((n) => /when the look ended; the clock moves only by a wait act/.test(n)), r.notes.join('\n'));
});

test('without it, nothing runs while nobody is at a screen: what fell due comes once when the person is back, and a note counts it', async (t) => {
  const r = await look({ definition: writeApp(t, dailyApp({ background: false })) }, { now: NOW, acts: [{ wait: 'P1W' }] });
  assert.equal(r.ok, true, lookText(r));
  const text = r.screens[1]!.text;
  assert.match(text, /today 2026-11-20/);
  const count = Number(/"count (\d+)/.exec(text)?.[1]);
  assert.ok(count <= 1, `the schedule did not run each day: ${text}`);
  const note = r.notes.find((n) => n.startsWith('nobody is at a screen while the clock moves'));
  assert.match(note ?? '', /^nobody is at a screen while the clock moves, so \d+ timers? set to fall due during the waits did not run then: /, r.notes.join('\n'));
});

test('at most 500 things fall due in one wait; the rest are left, and the note says where the clock stopped', async (t) => {
  const r = await look({ definition: writeApp(t, dailyApp({ background: true, every: 'PT2M' })) }, { now: NOW, acts: [{ wait: 'P1D' }] });
  assert.equal(r.ok, true, lookText(r));
  const note = r.notes.find((n) => n.startsWith('during the wait P1D'));
  assert.match(note ?? '', /^during the wait P1D, 500 things fell due, the most one wait lets come; more were due, so the clock stopped at 2026-11-1\dT\d\d:\d\d:\d\dZ$/, r.notes.join('\n'));
  assert.match(r.screens[1]!.after, /^wait P1D, to 2026-11-1\dT/);
  assert.notEqual(r.screens[1]!.after, 'wait P1D, to 2026-11-14T12:00:00Z', 'the clock stopped short of the end of the wait');
});

test('a wait is checked: an ISO 8601 duration, at most 366 days, at most 5 years in all', async (t) => {
  const path = writeApp(t, dailyApp({ background: false }));
  // A wait that is not accepted ends the walk: each is the first act of its own look, before a wait that would be accepted.
  const screens = [];
  for (const act of [{ wait: 'tomorrow' }, { wait: 3 }, { wait: 'P0D' }, { wait: 'P367D' }, { wait: 'PT' }, { wait: 'P1D', also: 1 }]) {
    const r = await look({ definition: path }, { now: NOW, acts: [act, { wait: 'P1D' }] as never });
    assert.equal(r.screens.length, 2);
    assert.equal(r.actsNotTried, 1);
    screens.push(...r.screens);
  }
  const p = [undefined, ...screens.filter((_, i) => i % 2 === 1).map((s) => s.problems[0])];
  assert.match(p[1]!, /^wait must be an ISO 8601 duration such as PT2H, P1D or P1W/);
  assert.match(p[2]!, /^wait must be an ISO 8601 duration/);
  assert.match(p[3]!, /^wait must be an ISO 8601 duration such as PT2H, P1D or P1W, longer than nothing/);
  assert.equal(p[4], 'one wait is at most 366 days; the act was skipped');
  // A wait longer than 64 characters is refused before the look starts (see look-copy.test.ts).
  assert.match(p[5]!, /^wait must be an ISO 8601 duration/);
  assert.match(p[6]!, /^it is not one of /);
  assert.ok(screens.every((s) => s.text.includes('today 2026-11-13')), 'the clock did not move');
  const years = [{ wait: 'P366D' }, { wait: 'P366D' }, { wait: 'P366D' }, { wait: 'P366D' }];
  const long = await look({ definition: path }, { now: NOW, acts: [...years, { wait: 'P1Y' }] });
  assert.deepEqual(long.screens.slice(1, 5).map((s) => s.problems), [[], [], [], []]);
  assert.equal(long.screens[4]!.after, 'wait P366D, to 2030-11-16T12:00:00Z');
  assert.equal(long.screens[5]!.problems[0], 'the waits of a look are at most 5 years together, and 362 days of them are left; the act was skipped', 'a year from 2030-11-16 is 365 days');
  const full = await look({ definition: path }, { now: NOW, acts: [...years, { wait: 'P362D' }, { wait: 'PT1S' }] });
  assert.deepEqual(full.screens[5]!.problems, []);
  assert.equal(full.screens[5]!.after, 'wait P362D, to 2031-11-13T12:00:00Z');
  assert.match(full.screens[6]!.problems[0]!, /^the waits of a look are at most 5 years together, and 0 days of them are left/);
});

test('a wait cut by the time limit says how far the clock got', async (t) => {
  // The limit leaves the app ample time to open on a busy machine, and the wait, a year of daily work run in code, outlasts it on a quick one.
  const r = await look({ definition: writeApp(t, dailyApp({ background: true, code: true })) }, { now: NOW, timeoutMs: 15_000, acts: [{ wait: 'P366D' }] });
  const got = r.notes.map((n) => /^the time limit came during the wait P366D; the clock had got to (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)$/.exec(n)?.[1]).find((d) => d !== undefined);
  assert.ok(got !== undefined, r.notes.join('\n'));
  assert.ok(got > NOW && got < '2027-11-14T12:00:00Z', got);
  assert.ok(r.notes.some((n) => n.startsWith('the look reached its time limit')), r.notes.join('\n'));
});

/** An app whose screen shows `env.today` and `env.now` as they are, and a derived entry that reads `env.now`. */
function clockApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-clock-face',
    version: '1.0.0',
    meta: { name: 'Clock face', description: 'Shows the time.' },
    uses: { catalogs: { core: CORE } },
    state: { stamp: { type: 'string', derive: '"at " + env.now', description: 'The time, worked out.' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Clock',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`today ${env.today} now ${env.now}`' } },
                { control: 'core:text', props: { value: '=state.stamp' } },
              ],
            },
          },
        },
      },
    },
  };
}

test('after each wait, however short, the screen shows the clock\'s time: env.today and env.now in a view, and an entry derived from env.now', async (t) => {
  const r = await look({ definition: writeApp(t, clockApp()) }, { now: NOW, acts: [{ wait: 'PT2M' }, { wait: 'P1D' }, { wait: 'P7D' }, { wait: 'PT30S' }] });
  assert.equal(r.ok, true, lookText(r));
  const shown = r.screens.map((s) => [/"today [^"]*"/.exec(s.text)?.[0], /"at [^"]*"/.exec(s.text)?.[0]]);
  assert.deepEqual(shown, [
    ['"today 2026-11-13 now 2026-11-13T12:00:00Z"', '"at 2026-11-13T12:00:00Z"'],
    ['"today 2026-11-13 now 2026-11-13T12:02:00Z"', '"at 2026-11-13T12:02:00Z"'],
    ['"today 2026-11-14 now 2026-11-14T12:02:00Z"', '"at 2026-11-14T12:02:00Z"'],
    ['"today 2026-11-21 now 2026-11-21T12:02:00Z"', '"at 2026-11-21T12:02:00Z"'],
    ['"today 2026-11-21 now 2026-11-21T12:02:30Z"', '"at 2026-11-21T12:02:30Z"'],
  ]);
});

/** A rule every minute, and a flow that moves on after one minute and then after one hour, with a permission to run unattended. */
function minuteApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-minutes',
    version: '1.0.0',
    meta: { name: 'Minutes', description: 'Counts minutes.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { clock: { contract: 'core:scheduler', description: 'Runs the app while it is closed.' } },
    grants: { unattended: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Counts while the app is closed.' } },
    state: { n: { type: 'integer', initial: 0, scope: 'shared', description: 'Minutes counted.' } },
    rules: { tick: { description: 'Counts a minute.', when: { every: 'PT1M' }, do: [{ set: 'state.n', to: '=state.n + 1' }] } },
    flows: { door: { description: 'Moves on by itself.', initial: 'a', states: { a: { after: { PT1M: { to: 'b' } } }, b: { after: { PT1H: { to: 'c' } } }, c: {} } } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Minutes', body: { control: 'core:text', props: { value: '=`count ${state.n}, door ${flows.door.state}`' } } } } } },
  };
}

test('a timer of one minute falls due at its moment like any other: a rule every minute counts each minute, and a flow after one minute moves on', async (t) => {
  const path = writeApp(t, minuteApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ wait: 'PT30M' }, { wait: 'PT30M' }, { wait: 'PT1M' }] });
  assert.equal(r.ok, true, lookText(r));
  const shown = r.screens.map((s) => /"count (\d+), door (\w)"/.exec(s.text)?.slice(1));
  // Thirty minutes run unattended, on behalf of the owner, who is the person of this look; coming back, the owner's session takes up
  // the schedule where the app left it, with nothing more for a minute that already ran.
  assert.deepEqual(shown[1], ['30', 'b']);
  // At 13:00 the flow is still in b, which it entered at 12:01; at 13:01 it is in c.
  assert.equal(shown[2]![1], 'b');
  assert.equal(shown[3]![1], 'c');
  assert.ok(Number(shown[2]![0]) >= 60 && Number(shown[3]![0]) > Number(shown[2]![0]), JSON.stringify(shown));
});

test('a rule every minute meets the bound of 500 in a wait of a day, and the note says where the clock stopped', async (t) => {
  const r = await look({ definition: writeApp(t, minuteApp()) }, { now: NOW, acts: [{ wait: 'P1D' }] });
  assert.equal(r.ok, true, lookText(r));
  const note = r.notes.find((n) => n.startsWith('during the wait P1D'));
  assert.match(note ?? '', /^during the wait P1D, 500 things fell due, the most one wait lets come; more were due, so the clock stopped at 2026-11-13T20:\d\d:00Z$/, r.notes.join('\n'));
});

test('across a year of waiting, env.now moves with the clock without a firing for each minute', async (t) => {
  let counts: { fired: number; ticks: number } | undefined;
  const r = await runLook({ definition: writeApp(t, clockApp()) }, { now: NOW, acts: [{ wait: 'P366D' }] }, { clock: (c) => (counts = c) });
  assert.equal(r.ok, true, lookText(r));
  assert.match(r.screens[1]!.text, /"today 2027-11-14 now 2027-11-14T12:00:00Z"/, r.screens[1]!.text);
  assert.ok(counts !== undefined);
  // About one refresh for each step of at most a day, where a refresh each minute would be more than half a million.
  assert.ok(counts.ticks <= 3 * 367, JSON.stringify(counts));
  assert.ok(counts.fired <= 10, JSON.stringify(counts));
});
