/**
 * An act names a control inside one item of a list, one row of a table or
 * one group with `in`, and picks among controls of one name with `nth`. A
 * name that fits several controls presses nothing, and the problem line
 * gives a ready act for each of the first two.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { look } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { CORE, NOW, here, writeApp } from './look-fixtures.ts';

export const HABITS = join(here, 'look-apps', 'habits', 'app.oad.json');
export const CHORES = join(here, 'look-apps', 'chores', 'app.oad.json');

const addHabit = (name: string): LookAct[] => [{ press: 'Add a habit' }, { set: 'Habit', value: name }, { press: 'Add' }];

test('habit tracker: two "Done today" buttons press nothing, the problem gives the acts, and in presses the one named', async () => {
  const r = await look({ definition: HABITS }, { now: NOW, acts: [...addHabit('Walk the dog'), ...addHabit('Read'), { press: 'Done today' }] });
  assert.equal(r.ok, true);
  const both = r.screens[7]!;
  assert.deepEqual(both.problems, [
    '"Done today" names 2 things on this screen (button (button) "Done today", button (button) "Done today"); nothing was pressed. Say which: {"press":"Done today","in":"Walk the dog"} for the first, {"press":"Done today","in":"Read"} for the second',
  ]);
  assert.doesNotMatch(both.text, /Undo today/);
  const named = await look({ definition: HABITS }, { now: NOW, acts: [...addHabit('Walk the dog'), ...addHabit('Read'), { press: 'Done today', in: 'Read' }] });
  const one = named.screens[7]!;
  assert.equal(one.after, 'press "Done today" in "Read"');
  assert.deepEqual(one.problems, []);
  assert.match(one.text, /"Walk the dog"\n.*"0 days in a row" caption\n.*"Done today"/);
  assert.match(one.text, /"Read"\n.*"1 day in a row" caption\n.*"Undo today"/);
});

test('chores: in names a chore shown in two lists, and the one that holds the button is pressed', async () => {
  const acts: LookAct[] = [
    { press: 'Join the house' },
    { press: 'Add a chore' },
    { set: 'Chore', value: 'Clean the bathroom' },
    { set: 'Who does it', value: 'You' },
    { press: 'Add' },
    { press: 'Add a chore' },
    { set: 'Chore', value: 'Take out the bins' },
    { set: 'Who does it', value: 'You' },
    { press: 'Add' },
  ];
  const r = await look({ definition: CHORES }, { now: NOW, acts: [...acts, { press: 'Done' }] });
  assert.equal(r.ok, true);
  assert.match(r.screens[10]!.problems[0]!, /^"Done" names 2 things on this screen .*Say which: \{"press":"Done","in":"Clean the bathroom"\} for the first, \{"press":"Done","in":"Take out the bins"\} for the second$/);
  const named = await look({ definition: CHORES }, { now: NOW, acts: [...acts, { press: 'Done', in: 'clean the bathroom' }, { press: 'Remove', in: 'Take out the bins' }] });
  const done = named.screens[10]!;
  assert.deepEqual(done.problems, [], 'a text without regard to case names the item');
  assert.match(done.text, /note \(badge\) "Done" success/);
  assert.match(done.text, /note \(badge\) "1 to do" warning/);
  const remove = named.screens[11]!;
  assert.deepEqual(remove.problems, []);
  assert.match(remove.text, /question q1: confirm removeChore at button \(button\) "Remove"/);
});

/** Two groups with an input and a button of the same names, and a table whose rows hold a button. */
function pantryApp(): Record<string, unknown> {
  const group = (title: string, entry: string): Record<string, unknown> => ({
    control: 'core:group',
    props: { title },
    children: [
      { control: 'core:numberInput', props: { label: 'Amount' }, bind: { value: `state.${entry}` } },
      { control: 'core:button', props: { label: 'Clear' }, on: { press: { run: 'clear', with: { which: entry } } } },
    ],
  });
  return {
    oad: '0.2',
    id: 'com.example.look-pantry',
    version: '1.0.0',
    meta: { name: 'Pantry', description: 'Counts what is in the pantry.' },
    uses: { catalogs: { core: CORE } },
    state: {
      milk: { type: 'number?', description: 'Milk.' },
      eggs: { type: 'number?', description: 'Eggs.' },
      stock: { type: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, qty: { type: 'integer' } } } }, initial: [{ id: 'r1', name: 'Rice', qty: 1 }, { id: 'r2', name: 'Beans', qty: 2 }, { id: 'r3', name: 'Beans', qty: 5 }], description: 'What is kept.' },
    },
    actions: {
      clear: { description: 'Clears the counts.', input: { which: { type: 'string', description: 'Which.' } }, steps: [{ set: 'state.milk', to: null }] },
      addOne: { description: 'One more.', input: { id: { type: 'string', description: 'Which row.' } }, steps: [{ patch: 'state.stock', where: 'item.id == input.id', with: { qty: '=item.qty + 1' } }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Pantry',
            body: {
              control: 'core:stack',
              children: [
                group('Milk', 'milk'),
                group('Eggs', 'eggs'),
                {
                  control: 'core:table',
                  props: { label: 'Stock', items: '=state.stock', columns: [{ field: 'name', label: 'Name' }, { field: 'qty', label: 'Count' }, { field: 'id', label: 'More', format: 'custom' }] },
                  slots: { cell: { control: 'core:button', props: { label: 'Add one' }, on: { press: { run: 'addOne', with: { id: '=item.id' } } } } },
                },
              ],
            },
          },
        },
      },
    },
  };
}

test('in names a group by its label and a row by a text it shows; nth picks among the same name, inside in too', async (t) => {
  const path = writeApp(t, pantryApp());
  // An act that cannot be done ends the walk, so each such act is the last of its own look.
  const walk = async (acts: LookAct[]) => (await look({ definition: path }, { now: NOW, acts })).screens;
  const s = await walk([{ set: 'Amount', value: 3, in: 'Milk' }, { set: 'Amount', value: '4', in: 'eggs' }, { press: 'Add one', in: 'Rice' }, { press: 'Add one', in: 'Beans' }]);
  assert.deepEqual(s[1]!.problems, []);
  assert.match(s[1]!.text, /group \(group\) "Milk"\n\s+- spinbutton \(numberInput\) "Amount" value 3/);
  assert.match(s[2]!.text, /group \(group\) "Eggs"\n\s+- spinbutton \(numberInput\) "Amount" value 4/);
  assert.deepEqual(s[3]!.problems, []);
  assert.match(s[3]!.text, /row: "Rice" \| 2 \|/);
  // Rice has 2 now, so the first row of beans is named by its key, the second by its count.
  // Both are rows of a table: each is offered as a row, with an act that reaches it.
  assert.equal(s[4]!.problems[0], '"Beans" is shown by 2 rows on this screen, so it does not say which row is meant; nothing was pressed. Say which: {"press":"Add one","in":"r2"} for the row "Beans | 2 | Add one", {"press":"Add one","in":"5"} for the row "Beans | 5 | Add one"');
  // nth counts inside the one place in names: a text that fits two places is still a problem.
  const nth = await walk([{ press: 'Add one', in: 'Rice' }, { press: 'Add one', in: 'Beans', nth: 2 }]);
  assert.equal(nth[2]!.problems[0], s[4]!.problems[0]);
  assert.equal(nth[2]!.after, 'press "Add one" in "Beans" number 2');
  assert.match(nth[2]!.text, /row: "Beans" \| 2 \|.*\n.*row: "Beans" \| 5 \|/);
  const first = await walk([{ press: 'Add one', in: 'Rice' }, { press: 'Add one', nth: 1 }, { press: 'Add one', nth: 4 }]);
  assert.deepEqual(first[2]!.problems, []);
  assert.match(first[2]!.text, /row: "Rice" \| 3 \|/, 'nth 1 is the first in the order the screen prints');
  assert.equal(first[3]!.problems[0], '"Add one" names 3 things on this screen, so there is no number 4; nothing was pressed');
  const both = await walk([{ set: 'Amount', value: 3 }]);
  assert.equal(both[1]!.problems[0], '"Amount" names 2 things on this screen (spinbutton (numberInput) "Amount", spinbutton (numberInput) "Amount"); nothing was written. Say which: {"set":"Amount","value":3,"in":"Milk"} for the first, {"set":"Amount","value":3,"in":"Eggs"} for the second');
  const key = await walk([{ press: 'Clear', in: 'r2' }]);
  assert.match(key[1]!.problems[0]!, /^nothing called "Clear" can be pressed in "r2"; it offers: "Add one"$/, 'a row is named by its key too');
});

test('in that fits no place lists texts that name one; in and nth of the wrong kind skip the act', async (t) => {
  const path = writeApp(t, pantryApp());
  const screens = [];
  for (const act of [{ press: 'Clear', in: 'Bread' }, { press: 'Clear', in: 5 }, { press: 'Clear', nth: 0 }, { set: 'Amount', value: 1, nth: 1.5 }, { press: 'Clear', in: 'Milk', also: true }]) {
    const r = await look({ definition: path }, { now: NOW, acts: [act as never, { set: 'Amount', value: 1, in: 'Milk' }] });
    assert.equal(r.screens.length, 2, 'the walk ends at the act');
    assert.equal(r.actsNotTried, 1);
    screens.push(...r.screens);
  }
  const p = [undefined, ...screens.filter((_, i) => i % 2 === 1).map((s) => s.problems[0])];
  assert.equal(p[1], 'no item, row or group on this screen shows "Bread"; nothing was pressed. Texts that name one: "Milk", "Eggs", "Rice", "2", "5"');
  assert.match(p[2]!, /^in must be a text of at most 500 characters/);
  // An in longer than 500 characters is refused before the look starts (see look-copy.test.ts).
  assert.match(p[3]!, /^nth must be a whole number from 1 to 10000/);
  assert.match(p[4]!, /^nth must be a whole number from 1 to 10000/);
  assert.match(p[5]!, /^it is not one of /);
  assert.ok(screens.every((s) => !/value [0-9]/.test(s.text)), 'nothing was written');
});

test('an item is named by the key the screen prints, with its quotes or without', async () => {
  const r = await look({ definition: HABITS }, { now: NOW, acts: [...addHabit('Walk'), ...addHabit('Walk')] });
  const keys = [...r.screens[6]!.text.matchAll(/item ("[^"]+"):/g)].map((m) => m[1]!);
  assert.equal(keys.length, 2);
  const twice = await look({ definition: HABITS }, { now: NOW, acts: [...addHabit('Walk'), ...addHabit('Walk'), { press: 'Done today', in: 'Walk' }] });
  assert.match(twice.screens[7]!.problems[0]!, /^"Walk" fits 2 items, rows or groups on this screen; nothing was pressed\. Texts that name one of them: "[0-9a-f-]+", "[0-9a-f-]+"$/);
  const again = await look({ definition: HABITS }, { now: NOW, acts: [...addHabit('Walk'), ...addHabit('Walk'), { press: 'Done today', in: keys[1]! }, { press: 'Remove', in: JSON.parse(keys[0]!) as string }] });
  const s = [undefined, ...again.screens];
  assert.deepEqual(s[8]!.problems, []);
  assert.match(s[8]!.text, /"0 days in a row"[^\n]*\n[^\n]*"Done today"[\s\S]*"1 day in a row"[^\n]*\n[^\n]*"Undo today"/, 'the second item was ticked');
  assert.deepEqual(s[9]!.problems, []);
  assert.match(s[9]!.text, /question q1: confirm removeHabit/);
});

test('on a screen of more places than are looked at for names, the problem line says none of the first 200 can be named, not that none can', async (t) => {
  // Two lists of the same 150 items: each text and key names two places. A last item, shown once, can be named.
  const items = Array.from({ length: 150 }, (_, i) => ({ id: `k${i}`, name: 'Same' }));
  const list = (label: string, from: string): Record<string, unknown> => ({ control: 'core:list', props: { label, items: from, itemKey: 'id' }, slots: { item: { control: 'core:button', props: { label: '=item.name' }, on: { press: { run: 'noop' } } } } });
  const path = writeApp(t, {
    oad: '0.2',
    id: 'com.example.look-many',
    version: '1.0.0',
    meta: { name: 'Many', description: 'Many places.' },
    uses: { catalogs: { core: CORE } },
    state: {
      items: { type: { type: 'array', items: { type: 'object' } }, initial: items, description: 'The items.' },
      last: { type: { type: 'array', items: { type: 'object' } }, initial: [{ id: 'only', name: 'Last' }], description: 'One more.' },
    },
    actions: { noop: { description: 'Nothing.', steps: [] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Many', body: { control: 'core:stack', children: [list('One', '=state.items'), list('Two', '=state.items'), list('Three', '=state.last')] } } } } },
  });
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Last', in: 'only' }, { press: 'Same', in: 'nowhere' }] });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
  assert.deepEqual(r.screens[1]!.problems, [], 'a place beyond the first 200 can be named');
  assert.equal(r.screens[2]!.problems[0], 'no item, row or group on this screen shows "nowhere"; nothing was pressed. None of the first 200 items, rows or groups on this screen can be named with in; use nth.');
});
