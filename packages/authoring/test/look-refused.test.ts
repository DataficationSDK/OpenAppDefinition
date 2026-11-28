/**
 * Who refused an act decides whether the walk goes on. What the app refuses
 * in its own words (an action's `require`) was done as a person would do
 * it: the refusal is printed as the app's and the walk goes on, for a press
 * and a value alike. An act a person could not do (a control behind an
 * open dialog, anything while a question waits for its answer) ends the
 * walk, with a problem line that says why and what to do. An act that
 * changes nothing but is not wrong goes on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A counter with a dialog, an action that asks, an action that requires, and a choice the app checks. */
function app(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-refused',
    version: '1.0.0',
    meta: { name: 'Refused', description: 'Acts the app or the screen refuses.' },
    uses: { catalogs: { core: CORE } },
    state: {
      open: { type: 'boolean', initial: false, description: 'Whether the dialog is open.' },
      count: { type: 'integer', initial: 0, description: 'How many adds.' },
      pick: { type: 'string', initial: 'a', description: 'The pick.' },
      note: { type: 'string', initial: 'hello', description: 'A note.' },
      cleared: { type: 'boolean', initial: false, description: 'Whether it was cleared.' },
    },
    actions: {
      show: { description: 'Opens the dialog.', steps: [{ set: 'state.open', to: true }] },
      hide: { description: 'Closes the dialog.', steps: [{ set: 'state.open', to: false }] },
      add: { description: 'Adds one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
      bump: { description: 'Never allowed.', require: [{ that: 'false', message: 'Bumping is closed.' }], steps: [{ set: 'state.count', to: '=state.count + 100' }] },
      clear: { description: 'Clears.', confirm: { message: 'Clear everything?' }, steps: [{ set: 'state.cleared', to: true }] },
      choose: { description: 'Chooses.', input: { v: { type: 'string', description: 'The value.' } }, require: [{ that: "input.v != 'b'", message: 'B is not allowed today.' }], steps: [{ set: 'state.pick', to: '=input.v' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Refused',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`count ${state.count} pick ${state.pick} cleared ${state.cleared}`' } },
                { control: 'core:button', props: { label: 'Add' }, on: { press: { run: 'add' } } },
                { control: 'core:button', props: { label: 'Bump' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'Clear' }, on: { press: { run: 'clear' } } },
                { control: 'core:button', props: { label: 'Details' }, on: { press: { run: 'show' } } },
                { control: 'core:choice', props: { label: 'Pick', value: '=state.pick', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }] }, on: { change: { run: 'choose', with: { v: '=event.value' } } } },
                { control: 'core:textInput', props: { label: 'Note' }, bind: { value: 'state.note' } },
                {
                  control: 'core:dialog',
                  props: { title: 'Details', open: '=state.open', dismissible: false },
                  children: [
                    { control: 'core:text', props: { value: 'Some details' } },
                    { control: 'core:button', props: { label: 'Done' }, on: { press: { run: 'hide' } } },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  };
}

function shown(text: string): string | undefined {
  return /"(count \d+ pick \w+ cleared \w+)"/.exec(text)?.[1];
}

test('a press behind an open dialog ends the walk, and the problem line names the dialog and what it holds', async (t) => {
  const path = writeApp(t, app());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Details' }, { press: 'Add' }, { press: 'Add' }] });
  assert.equal(r.screens.length, 3);
  assert.equal(r.actsNotTried, 1);
  assert.deepEqual(r.screens[2]!.problems, [
    '"Add" is behind the open dialog "Details", which shows "Some details" and offers to press "Done"; nothing behind an open dialog can be reached until the dialog is closed, so nothing was pressed',
    'the 1 act after this one was not tried; correct this act and run again',
  ]);
  assert.equal(shown(r.screens[2]!.text), 'count 0 pick a cleared false');
  // What the dialog offers can be pressed, and the walk goes on behind it once it is closed.
  const done = await look({ definition: path }, { now: NOW, acts: [{ press: 'Details' }, { press: 'Done' }, { press: 'Add' }] });
  assert.equal(done.actsNotTried, undefined);
  assert.equal(shown(done.screens[3]!.text), 'count 1 pick a cleared false');
});

test('a value written behind an open dialog ends the walk too', async (t) => {
  const path = writeApp(t, app());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Details' }, { set: 'Note', value: 'bye' }, { press: 'Add' }] });
  assert.equal(r.actsNotTried, 1);
  assert.match(r.screens[2]!.problems[0]!, /^"Note" is behind the open dialog "Details", .*, so nothing was written$/);
});

test('a press while a question waits ends the walk, and the problem line offers the answer', async (t) => {
  const path = writeApp(t, app());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Clear' }, { press: 'Add' }, { press: 'Add' }, { answer: 'yes' }] });
  assert.equal(r.screens.length, 3);
  assert.equal(r.actsNotTried, 2);
  assert.equal(
    r.screens[2]!.problems[0],
    'a question is waiting for an answer at button (button) "Clear" ("Clear everything?"), and nothing else on the screen can be done until it is answered; nothing was pressed. Answer it first with { "answer": "yes" } or { "answer": "no" }',
  );
  assert.equal(r.screens[2]!.problems[1], 'the 2 acts after this one were not tried; correct this act and run again');
  assert.match(lookText(r), /\n {2}question q1: confirm clear at button \(button\) "Clear"/);
  // A section, a value and going back are refused the same way while it waits.
  for (const act of [{ set: 'Note', value: 'bye' }, { back: true as const }]) {
    const x = await look({ definition: path }, { now: NOW, acts: [{ press: 'Clear' }, act, { press: 'Add' }] });
    assert.equal(x.actsNotTried, 1, JSON.stringify(act));
    assert.match(x.screens[2]!.problems[0]!, /^a question is waiting for an answer .* Answer it first with \{ "answer": "yes" \} or \{ "answer": "no" \}$/);
  }
});

test('a press and a value the app refuses in a require are the app\'s own refusals, and the walk goes on', async (t) => {
  const path = writeApp(t, app());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Bump' }, { set: 'Pick', value: 'b' }, { press: 'Add' }, { set: 'Pick', value: 'c' }] });
  assert.equal(r.actsNotTried, undefined);
  assert.equal(r.screens.length, 5);
  assert.equal(r.screens[1]!.problems[0], 'pressing "Bump" was refused: "Bumping is closed."');
  assert.equal(r.screens[2]!.problems[0], 'setting "Pick" to "b" was refused: "B is not allowed today."');
  assert.ok(r.screens[2]!.problems.includes('radiogroup (choice) "Pick" shows an error in the app\'s words: "B is not allowed today."'));
  assert.deepEqual(r.screens.map((s) => shown(s.text)), ['count 0 pick a cleared false', 'count 0 pick a cleared false', 'count 0 pick a cleared false', 'count 1 pick a cleared false', 'count 1 pick c cleared false']);
  assert.doesNotMatch(lookText(r), /not tried/);
});

test('going on as the person already looking, and writing the value an input has, change nothing and the walk goes on', async (t) => {
  const path = writeApp(t, app());
  const r = await look({ definition: path }, { now: NOW, acts: [{ as: 'local-user' }, { set: 'Note', value: 'hello' }, { press: 'Add' }] });
  assert.equal(r.actsNotTried, undefined);
  assert.equal(r.screens.length, 4);
  assert.equal(r.screens[1]!.after, 'as local-user "You", the owner, who holds every role');
  assert.deepEqual(r.screens.slice(1).map((s) => s.problems), [[], [], []]);
  assert.equal(shown(r.screens[3]!.text), 'count 1 pick a cleared false');
  // Someone who is not there still ends the walk.
  const other = await look({ definition: path }, { now: NOW, acts: [{ as: 'ana' }, { press: 'Add' }] });
  assert.equal(other.actsNotTried, 1);
});

test('a value the input\'s own limit refuses ends the walk, also after the app refused another value in the same code and words', async (t) => {
  const app = {
    oad: '0.2',
    id: 'com.example.look-spoof',
    version: '1.0.0',
    meta: { name: 'Amount', description: 'An amount.' },
    uses: { catalogs: { core: CORE } },
    state: { amount: { type: 'number', initial: 1, description: 'The amount.' }, count: { type: 'integer', initial: 0, description: 'Adds.' } },
    actions: {
      guard: { description: 'Refuses every value.', steps: [{ fail: 'action.invalidInput', message: 'the value is above 10' }] },
      add: { description: 'Adds one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
    },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Amount', body: { control: 'core:stack', children: [
      { control: 'core:text', props: { value: '=`count ${state.count}`' } },
      { control: 'core:numberInput', props: { label: 'Amount', value: '=state.amount', max: 10 }, on: { change: { run: 'guard' } } },
      { control: 'core:button', props: { label: 'Add' }, on: { press: { run: 'add' } } },
    ] } } } } },
  };
  const r = await look({ definition: writeApp(t, app) }, { now: NOW, acts: [{ set: 'Amount', value: 5 }, { set: 'Amount', value: 50 }, { press: 'Add' }] });
  assert.equal(r.screens[1]!.problems[0], 'setting "Amount" to 5 was refused: "the value is above 10"', 'the app refused: the walk goes on');
  assert.equal(r.actsNotTried, 1, 'the input refused: the walk ends there');
  assert.equal(r.screens.length, 3);
  assert.deepEqual(r.screens[2]!.problems.slice(0, 2), ['"Amount" did not take the value: "the value is above 10"; nothing was written', 'the 1 act after this one was not tried; correct this act and run again']);
});
