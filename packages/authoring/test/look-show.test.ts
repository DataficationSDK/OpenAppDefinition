/**
 * `show: 'last'` prints only the last screen whole: every screen before it
 * keeps its line, its questions and its problem lines, and one line in
 * place of its tree. The result itself is smaller, so the budget is spent
 * on what is printed. Anything but the two values is refused before the
 * look starts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { NOT_PRINTED } from '../src/look-fit.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A counter with a Go button, a Reset that asks first, and a button that is never enabled. */
function counterApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-show',
    version: '1.0.0',
    meta: { name: 'Counter', description: 'Counts presses.' },
    uses: { catalogs: { core: CORE } },
    state: { count: { type: 'integer', initial: 0, description: 'How many presses.' } },
    actions: {
      bump: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
      reset: { description: 'Start again from zero.', confirm: true, steps: [{ set: 'state.count', to: 0 }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Counter',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Count ${state.count}`' } },
                { control: 'core:button', props: { label: 'Go' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'Reset' }, on: { press: { run: 'reset' } } },
                { control: 'core:button', props: { label: 'Locked', disabled: true }, on: { press: { run: 'bump' } } },
              ],
            },
          },
        },
      },
    },
  };
}

const lines = (text: string, pattern: RegExp): string[] => text.split('\n').filter((l) => pattern.test(l));

test('a walk of ten acts with show "last" prints one tree and a line for every screen', async (t) => {
  const path = writeApp(t, counterApp());
  const acts: LookAct[] = Array.from({ length: 10 }, () => ({ press: 'Go' }));
  const last = await look({ definition: path }, { now: NOW, acts, show: 'last' });
  const all = await look({ definition: path }, { now: NOW, acts });
  assert.equal(last.ok, true, JSON.stringify(last.diagnostics ?? last.failure));
  const text = lookText(last);
  // The screen as the app opened, and one after each of the ten acts.
  assert.equal(lines(text, /^screen \d+: /).length, 11);
  assert.equal(lines(text, /^ {2}view home /).length, 1, 'one tree');
  assert.equal(lines(text, /^ {2}\(not printed: with show "last", only the last screen is printed whole\)$/).length, 10);
  assert.match(text, /screen 11: press "Go"\n {2}drawn as a card\n {2}view home "Counter"\n[\s\S]*"Count 10"/);
  assert.deepEqual(last.screens.slice(0, 10).map((s) => s.text), Array.from({ length: 10 }, () => NOT_PRINTED));
  assert.equal(last.screens[10]!.text, all.screens[10]!.text, 'the last screen is printed whole');
  assert.equal(lines(lookText(all), /^ {2}view home /).length, 11);
  const screenChars = (r: typeof all): number => r.screens.reduce((n, s) => n + s.text.length, 0);
  assert.ok(screenChars(last) * 2 < screenChars(all), 'the result itself is smaller, not only the text');
});

test('a screen not printed keeps its questions and its problem lines', async (t) => {
  const path = writeApp(t, counterApp());
  const r = await look({ definition: path }, { now: NOW, show: 'last', acts: [{ answer: 'yes' }, { press: 'Go' }, { press: 'Reset' }, { answer: 'no' }] });
  assert.deepEqual(r.screens[1]!.problems, ['no question is waiting for an answer']);
  assert.equal(r.screens[1]!.text, NOT_PRINTED);
  assert.match(r.screens[3]!.text, /^\(not printed: [^\n]*\)\nquestion q1: confirm reset at button \(button\) "Reset"/);
  assert.match(lookText(r), /\nscreen 2: answer yes\n {2}\(not printed[^\n]*\n {2}problem: no question is waiting for an answer\n/);
  assert.match(lookText(r), /\nscreen 4: press "Reset"\n {2}\(not printed[^\n]*\n {2}question q1: confirm reset/);
  assert.match(r.screens[4]!.text, /^drawn as a card\nview home/);
});

test('a walk that ended at an act that could not be done prints the screen it ended on whole', async (t) => {
  const path = writeApp(t, counterApp());
  const r = await look({ definition: path }, { now: NOW, show: 'last', acts: [{ press: 'Go' }, { press: 'Locked' }, { press: 'Go' }] });
  assert.equal(r.screens.length, 3);
  assert.equal(r.screens[1]!.text, NOT_PRINTED);
  assert.match(r.screens[2]!.text, /^drawn as a card\nview home[\s\S]*"Count 1"/);
  assert.deepEqual(r.screens[2]!.problems, ['"Locked" is disabled; nothing was pressed', 'the 1 act after this one was not tried; correct this act and run again']);
});

test('show takes "all" or "last" only, checked before the look starts', async (t) => {
  const path = writeApp(t, counterApp());
  for (const show of ['first', '', 'x'.repeat(1_000_000), 1, null, ['last']]) {
    const r = await look({ definition: path }, { now: NOW, show: show as never });
    assert.equal(r.ok, false);
    assert.equal(r.failure, 'The look could not start: show must be "all" or "last".');
    assert.deepEqual(r.screens, []);
  }
  const all = await look({ definition: path }, { now: NOW, show: 'all' });
  assert.equal(all.ok, true);
  assert.match(all.screens[0]!.text, /^drawn as a card\nview home/);
});

test('at the smallest budget, show "last" spends it on the last screen, where every screen whole runs out first', async (t) => {
  const path = writeApp(t, counterApp());
  const acts: LookAct[] = Array.from({ length: 10 }, () => ({ press: 'Go' }));
  const all = await look({ definition: path }, { now: NOW, acts, maxChars: 2000 });
  const last = await look({ definition: path }, { now: NOW, acts, maxChars: 2000, show: 'last' });
  for (const r of [all, last]) assert.ok(lookText(r).length <= 2000);
  assert.doesNotMatch(lookText(all), /^screen 11: /m);
  assert.match(lookText(last), /\nscreen 11: press "Go"\n {2}drawn as a card\n {2}view home "Counter"\n[\s\S]*"Count 10"/);
  assert.equal(lookText(last).split('\n').filter((l) => l.startsWith('screen ')).length, 11);
});
