/**
 * What the app says an act did (an action's `done` message) is printed by
 * a look on a line of its own, `said: "..."`, first in the text of the
 * screen the act led to, so that a model that writes an app sees that the
 * person is told. It is kept when only the last screen is printed whole.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import { lookLines } from '../src/look-fit.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A form that sends a request and goes back, an action that says nothing, and one that asks first. */
function requestApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-said',
    version: '1.0.0',
    meta: { name: 'Requests', description: 'Sends requests.' },
    uses: { catalogs: { core: CORE } },
    state: { sent: { type: 'string[]', initial: [], description: 'Every request sent.' } },
    actions: {
      send: {
        description: 'Send a request.',
        input: { what: { type: 'string', description: 'What is asked for.' } },
        output: 'integer',
        done: { message: '=`Request "${input.what}" sent:\n${output} waiting.`' },
        steps: [{ append: 'state.sent', value: '=input.what' }, { return: '=size(state.sent)' }],
      },
      tidy: { description: 'Tidy up.', steps: [] },
      clear: { description: 'Take back every request.', confirm: true, done: { message: 'Every request was taken back.' }, steps: [{ set: 'state.sent', to: [] }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Requests',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`${size(state.sent)} sent`' } },
                { control: 'core:button', props: { label: 'New request' }, on: { press: { navigate: 'ask' } } },
                { control: 'core:button', props: { label: 'Tidy' }, on: { press: { run: 'tidy' } } },
                { control: 'core:button', props: { label: 'Clear' }, on: { press: { run: 'clear' } } },
              ],
            },
          },
          ask: {
            title: 'New request',
            state: { what: { type: 'string?', description: 'What is being asked for.' } },
            body: {
              control: 'core:form',
              props: { submitLabel: 'Send' },
              on: { submit: [{ run: 'send', with: { what: "=default(view.what, '')" } }, { navigate: 'back' }] },
              children: [{ control: 'core:textInput', props: { label: 'What', required: true }, bind: { value: 'view.what' } }],
            },
          },
        },
      },
    },
  };
}

test('the screen after a press whose action says what it did starts with a said line; other screens have none', async (t) => {
  const path = writeApp(t, requestApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'New request' }, { set: 'What', value: 'a "standing" desk' }, { press: 'Send' }, { press: 'Tidy' }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], [], []]);
  const sent = r.screens[3]!.text.split('\n');
  // The app's words are quoted as JSON, so that a quotation mark or a line break in them cannot end the line.
  assert.equal(sent[0], `said: ${JSON.stringify('Request "a "standing" desk" sent: 1 waiting.')}`);
  assert.match(sent[1]!, /^view home "Requests"/, 'the screen the handler went back to follows');
  for (const i of [0, 1, 2, 4]) assert.ok(!r.screens[i]!.text.split('\n').some((l) => l.startsWith('said')), `screen ${i} says nothing`);
});

test('an answer that lets the action go on gives the said line on the screen it led to, and a short form keeps it', async (t) => {
  const path = writeApp(t, requestApp());
  const r = await look({ definition: path }, { now: NOW, show: 'last', acts: [{ press: 'Clear' }, { answer: 'yes' }, { press: 'Tidy' }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], []]);
  const answered = r.screens[2]!.text.split('\n');
  assert.equal(answered[1], 'said: "Every request was taken back."', 'kept under the line that says the screen is not printed');
  const printed = lookLines(r).join('\n');
  assert.match(printed, /screen 3: answer yes\n {2}\(not printed[^\n]*\n {2}said: "Every request was taken back\."/);
});
