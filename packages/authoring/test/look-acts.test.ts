/**
 * Acts name controls as a person would: by the name on the screen, exactly
 * first and then without regard to case. An act that cannot be done gives a
 * problem line and the next act runs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import { CORE, NOW, exampleDefinition, writeApp } from './look-fixtures.ts';

test('trip savings: the acts reach the form, fill it, submit it and show the new row', async () => {
  const r = await look(
    { definition: exampleDefinition('trip-savings') },
    { now: NOW, acts: [{ press: 'Add cash' }, { set: 'Amount', value: 25 }, { set: 'note', value: 'Birthday money' }, { press: 'Add' }] },
  );
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.screens.map((s) => s.after),
    ['opened', 'press "Add cash"', 'set "Amount" to 25', 'set "note" to "Birthday money"', 'press "Add"'],
  );
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], [], []]);
  assert.match(r.screens[1]!.text, /^view addCash "Add cash savings" \[2 of 2\]/);
  assert.match(r.screens[1]!.text, /form \(form\) "Cash deposit" not valid submit "Add"/);
  assert.match(r.screens[3]!.text, /form \(form\) "Cash deposit" valid submit "Add"/);
  assert.match(r.screens[3]!.text, /textbox \(textInput\) "Note" value "Birthday money"/, 'a name matches without regard to case');
  const after = r.screens[4]!.text;
  assert.match(after, /^view home "Your savings"/);
  assert.match(after, /grid \(table\) "Deposits" 17 row\(s\)/);
  assert.match(after, /row: "2026-11-13" \| 25 \| "Birthday money" \| \(note \(badge\) "Cash" info\)/);
  assert.match(after, /group \(stat\) "Saved so far" value 2064\.52 \(currency USD\)/);
});

test('a row of a table is pressed by its text or its first cell, and back leaves the view on top', async () => {
  const r = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, acts: [{ press: '2026-11-10 | 250 | Payday transfer | Bank' }, { back: true }, { press: '2026-11-06' }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], []]);
  assert.match(r.screens[1]!.text, /^view deposit "Payday transfer" \[2 of 2\] \[can go back\]/);
  assert.match(r.screens[2]!.text, /^view home "Your savings"\n/);
  assert.match(r.screens[3]!.text, /^view deposit "Round-up savings" \[2 of 2\]/, 'a row is also named by its first cell');
});

test('an act that cannot be done is a problem line that says what is there, and the walk ends there', async () => {
  // An answer with no question waiting is passed over; the act after it runs.
  const cases: [unknown, RegExp][] = [
    [{ press: 'Save' }, /^nothing called "Save" can be pressed on this screen; it offers: "Change goal", "Add cash", "2026-11-10 \| 250 \| Payday transfer \| Bank", /],
    [{ set: 'Colour', value: 'red' }, /^no input called "Colour" is on this screen; the inputs are: none$/],
    [{ section: 'Overview' }, /^no section is called "Overview"; the sections are: none$/],
    [{ jump: true }, /^it is not one of \{ section \}, \{ press, in\?, nth\? \}/],
    ['press', /^an act is an object such as \{ "press": "Save" \}; it was skipped$/],
  ];
  for (const [act, problem] of cases) {
    const r = await look({ definition: exampleDefinition('trip-savings') }, { now: NOW, acts: [{ answer: 'yes' }, act as never, { press: 'Add cash' }, { back: true }] });
    const problems = r.screens.map((s) => s.problems);
    assert.equal(r.screens.length, 3, `the walk ends at ${JSON.stringify(act)}`);
    assert.deepEqual(problems[1], ['no question is waiting for an answer']);
    assert.match(problems[2]![0]!, problem);
    assert.equal(problems[2]![1], 'the 2 acts after this one were not tried; correct this act and run again');
    assert.equal(r.actsNotTried, 2);
    assert.match(r.screens[2]!.text, /^view home/, 'nothing after it ran');
  }
});

/** Two buttons with one name, a question before resetting, and an input that refuses letters. */
function confirmApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-confirm',
    version: '1.0.0',
    meta: { name: 'Counter', description: 'Counts presses.' },
    uses: { catalogs: { core: CORE } },
    state: { count: { type: 'integer', initial: 3, description: 'How many presses.' }, size: { type: 'number?', description: 'A size.' } },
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
                { control: 'core:button', props: { label: 'go' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'Go on' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'Twice' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'twice' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'Reset' }, on: { press: { run: 'reset' } } },
                { control: 'core:numberInput', props: { label: 'Size' }, bind: { value: 'state.size' } },
              ],
            },
          },
        },
      },
    },
  };
}

test('exact names come first; two that match without regard to case are a problem that lists them', async (t) => {
  const path = writeApp(t, confirmApp());
  // The act that names two things comes last: an act that cannot be done ends the walk.
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'go' }, { press: 'GO ON' }, { set: 'Size', value: '12.5' }, { press: 'TWICE' }] });
  assert.deepEqual(r.screens[1]!.problems, []);
  assert.match(r.screens[1]!.text, /"Count 4"/, 'the exact "go" was pressed');
  assert.match(r.screens[2]!.text, /"Count 5"/);
  assert.deepEqual(r.screens[3]!.problems, []);
  assert.match(r.screens[3]!.text, /spinbutton \(numberInput\) "Size" value 12\.5/, 'a number given as text is written as a number');
  assert.deepEqual(r.screens[4]!.problems, ['"TWICE" names 2 things on this screen (button (button) "Twice", button (button) "twice"); nothing was pressed. Say which: {"press":"TWICE","nth":1} for the first, {"press":"TWICE","nth":2} for the second']);
  assert.match(r.screens[4]!.text, /"Count 5"/);
});

test('a question the app puts at a control is shown in the screen text, and answer gives the answer', async (t) => {
  const path = writeApp(t, confirmApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Reset' }, { answer: 'no' }, { press: 'Reset' }, { answer: 'yes' }] });
  const [, asked, no, again, yes] = r.screens;
  assert.deepEqual(asked!.problems, []);
  assert.match(asked!.text, /question/i);
  assert.match(asked!.text, /reset/);
  // A press while the question waits could not be done as a person would do it: the walk ends there.
  const waiting = await look({ definition: path }, { now: NOW, acts: [{ press: 'Reset' }, { press: 'Go on' }, { answer: 'no' }] });
  assert.match(waiting.screens[2]!.problems[0]!, /^a question is waiting for an answer at button \(button\) "Reset"/);
  assert.equal(waiting.actsNotTried, 1);
  // Saying no is what the person meant to do: a plain line says nothing was done, no problem line, and the walk goes on.
  assert.deepEqual(no!.problems, []);
  assert.ok(no!.text.split('\n').includes('not confirmed: the answer was no, so the action was not done'), no!.text);
  assert.doesNotMatch(no!.text, /\[error/, 'the page shows no failure at the control');
  assert.equal(r.actsNotTried, undefined);
  assert.deepEqual(r.screens.flatMap((s) => s.problems), []);
  assert.match(no!.text, /"Count 3"/, 'no leaves the count');
  assert.doesNotMatch(no!.text, /question/i);
  assert.match(again!.text, /question/i);
  assert.deepEqual(yes!.problems, []);
  assert.match(yes!.text, /"Count 0"/, 'yes resets it');
});

test('a section is chosen by its label or its id', async () => {
  const r = await look({ definition: exampleDefinition('purchase-approval') }, { now: NOW, acts: [{ section: 'Finance' }, { section: 'home' }, { section: 'finance' }, { section: 'FINANCE' }] });
  assert.deepEqual(r.sections, [{ id: 'home', label: 'Your requests' }, { id: 'finance', label: 'Finance' }]);
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], [], []]);
  assert.match(r.screens[1]!.text, /\*"Finance"/);
  assert.match(r.screens[2]!.text, /\*"Your requests"/);
  assert.match(r.screens[4]!.text, /\*"Finance"/);
});
