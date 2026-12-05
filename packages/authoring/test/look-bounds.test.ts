/**
 * Every bound of a look is reached and ends the look in time with a note:
 * the screen text in all, the number of acts, the time limit given out of
 * range, a view of ten thousand rows and a rule that keeps writing. The time
 * limit itself is reached in look-safety.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MAX_ACTS, MAX_ACTS_CEILING, look, lookText } from '../src/look.ts';
import { NOW, exampleDefinition, leftovers, longApp, resources, stuckApp, writeApp } from './look-fixtures.ts';

const total = (r: { screens: { text: string }[] }): number => r.screens.reduce((n, s) => n + s.text.length, 0);

test('screen text is cut at maxChars in all, with a note, and the look stops there', async (t) => {
  const path = writeApp(t, longApp(400));
  const r = await look({ definition: path }, { now: NOW, maxChars: 2000, acts: [{ back: true }, { back: true }] });
  assert.equal(r.ok, true);
  assert.equal(r.screens.length, 1, 'the first screen used it all');
  assert.ok(r.screens[0]!.text.endsWith('\n[cut]'));
  assert.ok(total(r) <= 2000);
  assert.ok(lookText(r).length <= 2000, `${lookText(r).length}`);
  assert.ok(r.notes.includes('the screen text reached maxChars (2000 characters in all) and was cut at screen 1; the look stopped there'), r.notes.join('\n'));
});

test('a maxChars below 2000 is raised to 2000, with a note', async (t) => {
  const path = writeApp(t, longApp(400));
  const r = await look({ definition: path }, { now: NOW, maxChars: 1 });
  assert.equal(r.ok, true);
  assert.ok(r.notes.includes('maxChars 1 is below 2000; the look took 2000'), r.notes.join('\n'));
  assert.ok(lookText(r).length <= 2000);
});

test('a view of ten thousand rows is bounded by the presenter and by maxChars', async (t) => {
  const path = writeApp(t, longApp(10_000));
  const before = resources();
  const r = await look({ definition: path }, { now: NOW });
  assert.equal(r.ok, true);
  assert.ok(total(r) <= 60_000 + '\n[cut]'.length, 'the default maxChars holds');
  assert.ok(r.notes.some((n) => n.startsWith('the screen text reached maxChars (60000 characters in all)')), r.notes.join('\n'));
  assert.ok(lookText(r).length <= 60_000);
  assert.deepEqual(await leftovers(before), []);
});

test('at most the default number of acts are done, with a note that names the setting', async () => {
  const acts = Array.from({ length: DEFAULT_MAX_ACTS + 5 }, () => ({ answer: 'yes' as const }));
  const r = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, acts, maxChars: 1_000_000, timeoutMs: 60_000 });
  assert.equal(r.ok, true);
  assert.equal(r.screens.length, 1 + DEFAULT_MAX_ACTS);
  assert.ok(r.notes.includes(`a look does at most ${DEFAULT_MAX_ACTS} acts (the setting maxActs is ${DEFAULT_MAX_ACTS}, and --max-acts raises it), so the last 5 acts of the ${DEFAULT_MAX_ACTS + 5} given were not tried`), r.notes.join('\n'));
  // No question is waiting: each answer's problem says so, and the next act runs.
  assert.ok(r.screens.slice(1).every((s) => s.after === 'answer yes' && s.problems.length === 1 && s.problems[0] === 'no question is waiting for an answer'));
  assert.equal(r.actsNotTried, undefined);
});

test('the setting maxActs sets the most acts a look does, below and above the default', async () => {
  const yes = (n: number) => Array.from({ length: n }, () => ({ answer: 'yes' as const }));
  const three = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, acts: yes(4), maxActs: 3 });
  assert.equal(three.ok, true);
  assert.equal(three.screens.length, 1 + 3);
  assert.ok(three.notes.includes('a look does at most 3 acts (the setting maxActs is 3, and --max-acts raises it), so the last act of the 4 given was not tried'), three.notes.join('\n'));
  const exact = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, acts: yes(3), maxActs: 3 });
  assert.equal(exact.screens.length, 1 + 3);
  assert.ok(!exact.notes.some((n) => n.startsWith('a look does at most')), exact.notes.join('\n'));
  const more = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, acts: yes(150), maxActs: 150, maxChars: 1_000_000, timeoutMs: 60_000 });
  assert.equal(more.ok, true);
  assert.equal(more.screens.length, 1 + 150);
  assert.ok(!more.notes.some((n) => n.startsWith('a look does at most')), more.notes.join('\n'));
});

test('a setting maxActs outside 1 to the ceiling, or not a whole number, is refused before anything starts', async () => {
  for (const bad of [0, -1, MAX_ACTS_CEILING + 1, 1.5, Number.NaN, '5' as unknown as number]) {
    const r = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, maxActs: bad });
    assert.equal(r.ok, false, String(bad));
    assert.equal(r.failure, `The look could not start: maxActs must be a whole number from 1 to ${MAX_ACTS_CEILING}.`, String(bad));
  }
  for (const good of [1, MAX_ACTS_CEILING]) {
    const r = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, maxActs: good, acts: [{ answer: 'yes' }] });
    assert.equal(r.ok, true, String(good));
  }
});

test('a time limit out of range is brought within 3000 to 60000 ms, with a note', async () => {
  const long = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, timeoutMs: 600_000 });
  assert.equal(long.ok, true);
  assert.ok(long.notes.includes('timeoutMs 600000 is outside 3000 to 60000; the look took 60000'));
  const short = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, timeoutMs: 5 });
  assert.ok(short.notes.includes('timeoutMs 5 is outside 3000 to 60000; the look took 3000'));
});

test('a rule that keeps writing is stopped by the runtime, and the look goes on', async (t) => {
  const path = writeApp(t, stuckApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Bump' }, { press: 'Bump' }] });
  assert.equal(r.ok, true);
  assert.equal(r.screens.length, 3);
  assert.ok(!r.notes.some((n) => n.includes('time limit') || n.includes('come to rest')), r.notes.join('\n'));
  assert.ok(r.notes.includes('the runtime stopped rules 2 times at its bound of 16 levels of rules set off by one piece of work (rule.cascade); what they would have done was not done'), r.notes.join('\n'));
});

test('options that are not valid are refused before anything runs', async () => {
  const cases: [unknown, string][] = [
    [{ people: [] }, 'people must list from 1 to 64 people, the owner first'],
    [{ as: 'nobody' }, 'as must be the id of one of the people: local-user'],
    [{ now: 'soon' }, 'now must be a date and time, such as 2026-11-24T09:00:00Z'],
    [{ maxChars: 1.5 }, 'maxChars must be a whole number of at most 1000000'],
    [{ maxChars: 1_000_001 }, 'maxChars must be a whole number of at most 1000000'],
    [{ acts: 'press' }, 'acts must be a list'],
    ['all of it', 'the options must be an object'],
  ];
  for (const [options, words] of cases) {
    const r = await look({ definition: exampleDefinition('trip-savings') }, options as never);
    assert.equal(r.ok, false);
    assert.equal(r.failure, `The look could not start: ${words}.`);
    assert.deepEqual(r.screens, []);
  }
});
