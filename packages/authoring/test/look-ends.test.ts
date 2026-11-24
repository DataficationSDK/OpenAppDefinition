/**
 * A walk ends at the first act that could not be done: the screen is shown
 * as it is with the problem line, the acts after it are not tried, and the
 * problem lines and the result say how many. An answer with no question
 * waiting is passed over, and a press the app itself refuses is the app's
 * doing: in both the walk goes on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A counter with a Go button, a button that is never enabled, a button the app refuses, and a number input. */
function counterApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-ends',
    version: '1.0.0',
    meta: { name: 'Counter', description: 'Counts presses.' },
    uses: { catalogs: { core: CORE } },
    state: { count: { type: 'integer', initial: 0, description: 'How many presses.' }, size: { type: 'number?', description: 'A size.' } },
    actions: {
      bump: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
      refuse: { description: 'Always refused.', steps: [{ fail: 'demo.refused', message: 'Not today.' }] },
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
                { control: 'core:button', props: { label: 'Locked', disabled: true }, on: { press: { run: 'bump' } } },
                { control: 'core:button', props: { label: 'Refuse' }, on: { press: { run: 'refuse' } } },
                { control: 'core:numberInput', props: { label: 'Size' }, bind: { value: 'state.size' } },
              ],
            },
          },
        },
      },
    },
  };
}

function count(text: string): string | undefined {
  return /"Count (\d+)"/.exec(text)?.[1];
}

const NOT_TRIED_2 = 'the 2 acts after this one were not tried; correct this act and run again';

/** Looks with `act` after one Go and before two more: the walk must end at `act`. */
async function endsAt(path: string, act: LookAct): Promise<Awaited<ReturnType<typeof look>>> {
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Go' }, act, { press: 'Go' }, { press: 'Go' }] });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  assert.equal(r.screens.length, 3, `the walk ends at ${JSON.stringify(act)}`);
  assert.equal(count(r.screens[2]!.text), '1', 'no act after it was done');
  assert.equal(r.screens[2]!.problems[1], NOT_TRIED_2);
  assert.equal(r.actsNotTried, 2);
  return r;
}

test('a control that is not available ends the walk, and the text says how many acts were not tried', async (t) => {
  const path = writeApp(t, counterApp());
  const r = await endsAt(path, { press: 'Locked' });
  assert.equal(r.screens[2]!.problems[0], '"Locked" is disabled; nothing was pressed');
  assert.match(lookText(r), /\nscreen 3: press "Locked"\n[\s\S]*\n {2}problem: "Locked" is disabled; nothing was pressed\n {2}problem: the 2 acts after this one were not tried; correct this act and run again\n/);
  assert.doesNotMatch(lookText(r), /screen 4:/);
});

test('nothing of the name, and several of the name, end the walk', async (t) => {
  const path = writeApp(t, counterApp());
  assert.match((await endsAt(path, { press: 'Stop' })).screens[2]!.problems[0]!, /^nothing called "Stop" can be pressed on this screen/);
  assert.match((await endsAt(path, { set: 'Size', value: 1, nth: 2 })).screens[2]!.problems[0]!, /^"Size" names 1 thing on this screen, so there is no number 2/);
});

test('a value that is not accepted ends the walk', async (t) => {
  const path = writeApp(t, counterApp());
  const r = await endsAt(path, { set: 'Size', value: 'large' });
  assert.match(r.screens[2]!.problems[0]!, /^"Size" did not take the value: /);
});

test('nowhere to go back to ends the walk', async (t) => {
  const path = writeApp(t, counterApp());
  const r = await endsAt(path, { back: true });
  assert.match(r.screens[2]!.problems[0]!, /^there was no going back: /);
});

test('the last act that could not be done leaves nothing untried, and the result has no count', async (t) => {
  const path = writeApp(t, counterApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Go' }, { press: 'Locked' }] });
  assert.deepEqual(r.screens[2]!.problems, ['"Locked" is disabled; nothing was pressed']);
  assert.equal(r.actsNotTried, undefined);
});

test('an answer with no question waiting is passed over, and a press the app refuses is the app\'s own doing: the walk goes on', async (t) => {
  const path = writeApp(t, counterApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ answer: 'yes' }, { press: 'Go' }, { press: 'Refuse' }, { press: 'Go' }] });
  assert.equal(r.screens.length, 5);
  assert.deepEqual(r.screens[1]!.problems, ['no question is waiting for an answer']);
  assert.match(r.screens[3]!.problems[0]!, /^pressing "Refuse" was refused: /);
  assert.deepEqual(r.screens.map((s) => count(s.text)), ['0', '0', '1', '1', '2']);
  assert.equal(r.actsNotTried, undefined);
  assert.doesNotMatch(lookText(r), /not tried/);
});
