/**
 * `in` names the place that shows a text itself: an item of a list is named
 * by what it shows outside the items nested in it, so a housemate is named
 * by their name even when a chore of theirs shows it too. When the places a
 * text names sit one inside another, nothing is chosen, and the problem
 * line gives an act for each. `nth` inside a place counts the controls of
 * its own level first, then those nested deeper.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/**
 * Housemates, each showing their name and a Remove button, each with a list
 * of their chores, each chore showing its title, who does it (unless
 * `who` is false) and a Remove of its own. With `listFirst` the chores are
 * printed before the housemate's own button.
 */
function houseApp(options: { who?: boolean; listFirst?: boolean } = {}): Record<string, unknown> {
  const house = [
    { id: 'ana', name: 'Ana', chores: [{ id: 'c1', title: 'Bins', who: 'Ana' }] },
    { id: 'bob', name: 'Bob', chores: [{ id: 'c2', title: 'Dishes', who: 'Bob' }] },
  ];
  const chores = {
    control: 'core:list',
    props: { label: 'Chores', items: '=item.chores', itemKey: 'id' },
    slots: {
      item: {
        control: 'core:stack',
        children: [
          { control: 'core:text', props: { value: '=item.title' } },
          ...(options.who === false ? [] : [{ control: 'core:text', props: { value: '=item.who' } }]),
          { control: 'core:button', props: { label: 'Remove' }, on: { press: { run: 'remove', with: { what: '=`chore ${item.title}`' } } } },
        ],
      },
    },
  };
  const own = { control: 'core:button', props: { label: 'Remove' }, on: { press: { run: 'remove', with: { what: '=`housemate ${item.name}`' } } } };
  const name = { control: 'core:text', props: { value: '=item.name' } };
  return {
    oad: '0.2',
    id: 'com.example.look-house',
    version: '1.0.0',
    meta: { name: 'House', description: 'Housemates and their chores.' },
    uses: { catalogs: { core: CORE } },
    state: {
      house: { type: { type: 'array', items: { type: 'object' } }, initial: house, scope: 'shared', description: 'People and chores.' },
      removed: { type: 'string', initial: 'none', scope: 'shared', description: 'What was removed last.' },
    },
    actions: { remove: { description: 'Removes one.', input: { what: { type: 'string', description: 'Which.' } }, steps: [{ set: 'state.removed', to: '=input.what' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'House',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`removed ${state.removed}`' } },
                {
                  control: 'core:list',
                  props: { label: 'Housemates', items: '=state.house', itemKey: 'id' },
                  slots: { item: { control: 'core:stack', children: options.listFirst === true ? [name, chores, own] : [name, own, chores] } },
                },
              ],
            },
          },
        },
      },
    },
  };
}

function removed(text: string): string | undefined {
  return /"removed ([^"]*)"/.exec(text)?.[1];
}

/** The acts a problem line offers, read back from it. */
function offered(problem: string): LookAct[] {
  return [...problem.matchAll(/(\{"press":[^}]*\})/g)].map((m) => JSON.parse(m[1]!) as LookAct);
}

test('a name a housemate and a chore inside it both show presses nothing; each offered act presses its own', async (t) => {
  const path = writeApp(t, houseApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Ana' }] });
  assert.equal(r.ok, true);
  const ana = r.screens[1]!;
  assert.equal(removed(ana.text), 'none', 'nothing was pressed');
  assert.equal(
    ana.problems[0],
    '"Ana" fits 2 items, rows or groups on this screen, one inside another, so it does not say which is meant; nothing was pressed. Say which: {"press":"Remove","nth":1} for the outer one, {"press":"Remove","in":"Bins"} for the one inside it',
  );
  // A chore's Remove, named by the chore's title.
  const bins = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Bins' }] });
  assert.deepEqual(bins.screens[1]!.problems, []);
  assert.equal(removed(bins.screens[1]!.text), 'chore Bins');
  // Each act the problem line offers presses the one it was offered for.
  const [outer, inner] = offered(ana.problems[0]!);
  const followed = await look({ definition: path }, { now: NOW, acts: [outer!, inner!] });
  assert.deepEqual(followed.screens.map((s) => s.problems), [[], [], []]);
  assert.deepEqual(followed.screens.map((s) => removed(s.text)), ['none', 'housemate Ana', 'chore Bins']);
});

test('a housemate named by their own text: nth counts their own Remove first, and the chore nested in them after it', async (t) => {
  // The chores show no name, and print before the housemate's own button.
  const path = writeApp(t, houseApp({ who: false, listFirst: true }));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Ana', nth: 1 }, { press: 'Remove', in: 'Ana', nth: 2 }, { press: 'Remove', in: 'Ana', nth: 3 }] });
  assert.equal(r.ok, true);
  const both = (await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Ana' }] })).screens[1]!;
  assert.equal(removed(both.text), 'none');
  assert.match(both.problems[0]!, /^"Remove" names 2 things in "Ana" .*Say which: \{"press":"Remove","in":"Ana","nth":1\} for the first, \{"press":"Remove","in":"Bins"\} for the second$/);
  assert.equal(removed(r.screens[1]!.text), 'housemate Ana', 'nth 1 is the housemate\'s own, though the screen prints it after the chore');
  assert.equal(removed(r.screens[2]!.text), 'chore Bins', 'controls nested deeper are counted after those of the place itself');
  assert.equal(r.screens[3]!.problems[0], '"Remove" names 2 things in "Ana", so there is no number 3; nothing was pressed');
  const [first, second] = offered(both.problems[0]!);
  const followed = await look({ definition: path }, { now: NOW, acts: [first!, second!] });
  assert.deepEqual(followed.screens.map((s) => removed(s.text)), ['none', 'housemate Ana', 'chore Bins']);
});

/** A group (a card on the screen) holding a table of groceries whose rows each have a Remove button, and a second group that shows the same items with no button. */
function groceriesApp(): Record<string, unknown> {
  const items = [
    { id: 'g1', name: 'Milk', qty: 1 },
    { id: 'g2', name: 'Eggs', qty: 12 },
  ];
  return {
    oad: '0.2',
    id: 'com.example.look-groceries',
    version: '1.0.0',
    meta: { name: 'Groceries', description: 'What to buy.' },
    uses: { catalogs: { core: CORE } },
    state: {
      items: { type: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, qty: { type: 'integer' } } } }, initial: items, description: 'What to buy.' },
      removed: { type: 'string', initial: 'none', description: 'What was removed last.' },
    },
    actions: { remove: { description: 'Removes one.', input: { what: { type: 'string', description: 'Which.' } }, steps: [{ set: 'state.removed', to: '=input.what' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Groceries',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`removed ${state.removed}`' } },
                {
                  control: 'core:group',
                  props: { title: 'To buy' },
                  children: [
                    {
                      control: 'core:table',
                      props: { label: 'List', items: '=state.items', columns: [{ field: 'name', label: 'Name' }, { field: 'qty', label: 'Count' }, { field: 'id', label: 'Remove', format: 'custom' }] },
                      slots: { cell: { control: 'core:button', props: { label: 'Remove' }, on: { press: { run: 'remove', with: { what: '=item.name' } } } } },
                    },
                  ],
                },
                {
                  control: 'core:group',
                  props: { title: 'Bought last week' },
                  children: [{ control: 'core:list', props: { label: 'Last week', items: '=state.items', itemKey: 'id' }, slots: { item: { control: 'core:text', props: { value: '=item.name' } } } }],
                },
              ],
            },
          },
        },
      },
    },
  };
}

test('a table inside a group: a row is named by what it shows, the group by its title, and the list that shows the same names without a button is passed over', async (t) => {
  const path = writeApp(t, groceriesApp());
  // The act that names two things comes last: an act that cannot be done ends the walk.
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Eggs' }, { press: 'Remove', in: 'To buy', nth: 2 }, { press: 'Remove', in: 'Milk' }, { press: 'Remove', in: 'To buy' }] });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  const s = r.screens;
  // Eggs is shown by a row of the table and by an item of the other list; only the row holds a Remove.
  assert.deepEqual(s[1]!.problems, []);
  assert.equal(removed(s[1]!.text), 'Eggs');
  assert.equal(removed(s[2]!.text), 'Eggs', 'nth counts the rows in the group');
  assert.deepEqual(s[3]!.problems, []);
  assert.equal(removed(s[3]!.text), 'Milk');
  assert.match(s[4]!.problems[0]!, /^"Remove" names 2 things in "To buy" .*Say which: \{"press":"Remove","in":"Milk"\} for the first, \{"press":"Remove","in":"Eggs"\} for the second$/);
});
