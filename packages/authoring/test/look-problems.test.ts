/**
 * An input's problems are printed when the page shows them: once the person
 * worked on its value, or once its form tried to submit; until then a
 * required input only says that it is required. A value the app sets of
 * its own, such as a field cleared after a submit, makes the input
 * untouched again, as on the page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A form with a required note, kept in the app's state and cleared once it is added; and a required input outside any form. */
function notesApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-problems',
    version: '1.0.0',
    meta: { name: 'Notes', description: 'Notes.' },
    uses: { catalogs: { core: CORE } },
    state: {
      note: { type: 'string?', description: 'The note being written.' },
      title: { type: 'string?', description: 'A title.' },
      notes: { type: { type: 'array', items: { type: 'string' } }, initial: [], description: 'Notes added.' },
    },
    actions: { add: { description: 'Adds the note.', steps: [{ append: 'state.notes', value: '=state.note' }, { set: 'state.note', to: null }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Notes',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`notes ${size(state.notes)}`' } },
                { control: 'core:textInput', props: { label: 'Title', required: true }, bind: { value: 'state.title' } },
                {
                  control: 'core:form',
                  props: { submitLabel: 'Add note' },
                  on: { submit: { run: 'add' } },
                  children: [{ control: 'core:textInput', props: { label: 'Note', required: true }, bind: { value: 'state.note' } }],
                },
              ],
            },
          },
        },
      },
    },
  };
}

const PROBLEM = '[problem: Enter a value.]';
const line = (text: string, label: string): string => text.split('\n').find((l) => l.includes(`(textInput) "${label}"`)) ?? '';

test('a required input nobody worked on says only that it is required', async (t) => {
  const r = await look({ definition: writeApp(t, notesApp()) }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  for (const label of ['Title', 'Note']) {
    assert.match(line(r.screens[0]!.text, label), / required/, label);
    assert.ok(!line(r.screens[0]!.text, label).includes(PROBLEM), line(r.screens[0]!.text, label));
  }
});

test('an input shows its problem once a value was written to it, and its form\'s inputs once it tried to submit', async (t) => {
  const path = writeApp(t, notesApp());
  // A form that refuses to submit ends the walk: the screen shows the problems at its inputs.
  const tried = await look({ definition: path }, { now: NOW, acts: [{ set: 'Title', value: '' }, { press: 'Add note' }, { press: 'Add note' }] });
  const [, cleared, refused] = tried.screens;
  assert.ok(line(cleared!.text, 'Title').includes(PROBLEM), line(cleared!.text, 'Title'));
  assert.ok(!line(cleared!.text, 'Note').includes(PROBLEM), 'the form has not tried to submit');
  assert.ok(line(refused!.text, 'Note').includes(PROBLEM), `${line(refused!.text, 'Note')}: the form tried to submit`);
  assert.deepEqual(refused!.problems, [
    '"Add note" did not submit the form: some inputs in the form are not acceptable yet, and the screen shows the problems at its inputs; nothing was sent',
    'the 1 act after this one was not tried; correct this act and run again',
  ]);
  const r = await look({ definition: path }, { now: NOW, acts: [{ set: 'Title', value: '' }, { set: 'Note', value: 'Call back on Friday' }, { press: 'Add note' }] });
  const [, , written, added] = r.screens;
  assert.ok(!line(written!.text, 'Note').includes(PROBLEM), line(written!.text, 'Note'));
  assert.match(added!.text, /"notes 1"/);
  // The app cleared the note after it was added: the input is untouched again, and its problem waits, as on the page.
  assert.ok(!line(added!.text, 'Note').includes(PROBLEM), line(added!.text, 'Note'));
  assert.match(line(added!.text, 'Note'), / required/);
  // The title the look wrote to stays touched.
  assert.ok(line(added!.text, 'Title').includes(PROBLEM), line(added!.text, 'Title'));
});
