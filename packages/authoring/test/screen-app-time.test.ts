/**
 * The screen's time, with the page's timers and clock mocked: what the app
 * sets falls due when it is due, `now` follows the page, pausing stops it,
 * and many due timers fire in order a bounded number per turn. Also the
 * bound on lines said.
 */
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { LINES_PER_SECOND, PageTime, TIMERS_PER_TURN, boundedSay } from '../src/screen/app.ts';
import { LookClock } from '../src/memory-host.ts';
import type { ScreenLine } from '../src/screen/types.ts';

const START = Date.parse('2026-03-02T09:00:00Z');

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START }));
afterEach(() => mock.timers.reset());

function driven(): { clock: LookClock; time: PageTime; fired: { id: string; at: number }[]; set(id: string, ms: number): void } {
  const clock = new LookClock(new Date(START).toISOString());
  const time = new PageTime({ clock });
  const fired: { id: string; at: number }[] = [];
  return { clock, time, fired, set: (id, ms) => void clock.setTimer(() => fired.push({ id, at: clock.time }), ms) };
}

test('a timer the app sets falls due when it is due, not before, and at its own moment', () => {
  const t = driven();
  t.time.start();
  t.set('a', 250);
  mock.timers.tick(249);
  assert.deepEqual(t.fired, []);
  mock.timers.tick(1);
  assert.deepEqual(t.fired, [{ id: 'a', at: START + 250 }]);
  t.time.stop();
});

test('a timer set earlier than the one waited for is woken for at its own moment', () => {
  const t = driven();
  t.time.start();
  t.set('late', 900);
  mock.timers.tick(10);
  t.set('early', 30);
  mock.timers.tick(30);
  assert.deepEqual(t.fired.map((f) => f.id), ['early']);
  mock.timers.tick(860);
  assert.deepEqual(t.fired.map((f) => f.id), ['early', 'late']);
  t.time.stop();
});

test('now follows the page’s time at least once a second while nothing falls due', () => {
  const t = driven();
  t.time.start();
  mock.timers.tick(1000);
  assert.equal(t.clock.time, START + 1000);
  mock.timers.tick(3000);
  assert.equal(t.clock.time, START + 4000);
  t.time.stop();
});

test('paused, time stops for the app; running again moves it to the present and fires what fell due, in order', () => {
  const t = driven();
  t.time.start();
  t.set('b', 2000);
  t.set('a', 1500);
  t.time.setPaused(true);
  mock.timers.tick(5000);
  assert.deepEqual(t.fired, []);
  assert.equal(t.clock.time, START);
  t.time.setPaused(false);
  assert.deepEqual(t.fired, [{ id: 'a', at: START + 1500 }, { id: 'b', at: START + 2000 }]);
  assert.equal(t.clock.time, START + 5000);
  t.time.stop();
});

test('a thousand due timers fire in order, at most a turn’s worth at a time, the rest in later turns', () => {
  const t = driven();
  for (let i = 0; i < 1000; i++) t.set(String(i), 10 + i);
  // Each turn of the page is one call of `step`: count what each fires.
  const turns: number[] = [];
  const step = t.time.step.bind(t.time);
  t.time.step = () => {
    const before = t.fired.length;
    step();
    turns.push(t.fired.length - before);
  };
  t.time.setPaused(true);
  mock.timers.tick(5000);
  t.time.setPaused(false);
  assert.equal(t.fired.length, TIMERS_PER_TURN);
  for (let i = 0; i < 100 && t.fired.length < 1000; i++) mock.timers.tick(0);
  assert.ok(turns.every((n) => n <= TIMERS_PER_TURN), turns.join(','));
  assert.ok(turns.length >= Math.ceil(1000 / TIMERS_PER_TURN));
  assert.equal(t.fired.length, 1000);
  assert.deepEqual(t.fired.map((f) => Number(f.id)), Array.from({ length: 1000 }, (_, i) => i));
  assert.ok(t.fired.every((f, i) => f.at === START + 10 + i), 'each fired at its own moment');
  t.time.stop();
});

test('once stopped, nothing fires and the clock no longer follows the page', () => {
  const t = driven();
  t.time.start();
  t.set('a', 100);
  t.time.stop();
  mock.timers.tick(5000);
  assert.deepEqual(t.fired, []);
  assert.equal(t.clock.time, START);
  t.time.setPaused(false);
  mock.timers.tick(5000);
  assert.deepEqual(t.fired, []);
});

test('at most a few lines are said in a second; more are dropped, and a failing listener changes nothing', () => {
  const lines: ScreenLine[] = [];
  const say = boundedSay((line) => lines.push(line));
  for (let i = 0; i < 10; i++) say({ kind: 'step', step: 'share' });
  assert.equal(lines.length, LINES_PER_SECOND);
  mock.timers.tick(999);
  say({ kind: 'code' });
  assert.equal(lines.length, LINES_PER_SECOND);
  mock.timers.tick(1);
  say({ kind: 'code' });
  assert.equal(lines.length, LINES_PER_SECOND + 1);
  const failing = boundedSay(() => {
    throw new Error('no');
  });
  failing({ kind: 'code' });
  boundedSay(undefined)({ kind: 'code' });
});
