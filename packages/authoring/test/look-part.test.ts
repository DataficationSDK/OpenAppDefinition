/**
 * `in` takes a part of a text: when no place is named by the whole of one
 * of its texts or by its key, a part of at least three characters names
 * the one place that shows it itself, compared as a person reads it and
 * without regard to case. The screen's line and every ready act give the
 * whole text, so that what was acted in is plain.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

interface Row {
  id: string;
  text: string;
  /** Things inside the row, each with a Remove of its own. */
  parts?: { id: string; text: string }[];
}

/** Spending rows, each showing its text with a Remove button and two buttons both called Mark; a row may hold a list of its own. */
function spendingApp(rows: Row[]): Record<string, unknown> {
  const button = (label: string, what: string): unknown => ({ control: 'core:button', props: { label }, on: { press: { run: 'remove', with: { what } } } });
  return {
    oad: '0.2',
    id: 'com.example.look-spending',
    version: '1.0.0',
    meta: { name: 'Spending', description: 'What was spent.' },
    uses: { catalogs: { core: CORE } },
    state: {
      rows: { type: { type: 'array', items: { type: 'object' } }, initial: rows.map((r) => ({ parts: [], ...r })), description: 'What was spent.' },
      removed: { type: 'string', initial: 'none', description: 'What was pressed last.' },
    },
    actions: { remove: { description: 'Notes what was pressed.', input: { what: { type: 'string', description: 'Which.' } }, steps: [{ set: 'state.removed', to: '=input.what' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Spending',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`removed ${state.removed}`' } },
                {
                  control: 'core:list',
                  props: { label: 'Spent', items: '=state.rows', itemKey: 'id' },
                  slots: {
                    item: {
                      control: 'core:stack',
                      children: [
                        { control: 'core:text', props: { value: '=item.text' } },
                        button('Remove', '=item.id'),
                        button('Mark', '=`paid ${item.id}`'),
                        button('Mark', '=`flagged ${item.id}`'),
                        {
                          control: 'core:list',
                          props: { label: 'Parts', items: '=item.parts', itemKey: 'id' },
                          slots: { item: { control: 'core:stack', children: [{ control: 'core:text', props: { value: '=item.text' } }, button('Remove', '=`part ${item.id}`')] } },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          },
        },
      },
    },
  };
}

const CONCERT = 'Oct 12, 2026: Concert (fun) 40.00';
const GROCERIES = 'Oct 14, 2026: Groceries (food) 12.50';
const TICKETS = 'Oct 15, 2026: Concert tickets $4 (fun) 8.00';

function removed(text: string): string | undefined {
  return /"removed ([^"]*)"/.exec(text)?.[1];
}

test('a part of a row\'s text names that row, and the screen line gives the whole text', async (t) => {
  const path = writeApp(t, spendingApp([{ id: 'e1', text: CONCERT }, { id: 'e2', text: GROCERIES }]));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Concert' }, { press: 'Remove', in: 'groceries (FOOD)' }] });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], []]);
  assert.deepEqual(r.screens.map((s) => removed(s.text)), ['none', 'e1', 'e2']);
  assert.equal(r.screens[1]!.after, `press "Remove" in "${CONCERT}"`);
  assert.equal(r.screens[2]!.after, `press "Remove" in "${GROCERIES}"`, 'compared without regard to case');
});

test('a part two rows show presses nothing, and the problem line lists a text for each', async (t) => {
  const path = writeApp(t, spendingApp([{ id: 'e1', text: CONCERT }, { id: 'e2', text: GROCERIES }, { id: 'e3', text: TICKETS }]));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Concert' }] });
  assert.equal(r.ok, true);
  assert.equal(removed(r.screens[1]!.text), 'none');
  assert.equal(r.screens[1]!.after, 'press "Remove" in "Concert"');
  assert.equal(r.screens[1]!.problems[0], `"Concert" is a part of the texts of 2 items, rows or groups on this screen, so it does not say which is meant; nothing was pressed. Texts that name one of them: "${CONCERT}", "${TICKETS}"`);
});

test('a part a row and a thing inside it both show presses nothing', async (t) => {
  const path = writeApp(t, spendingApp([{ id: 'e1', text: 'Anabel at the market', parts: [{ id: 'p1', text: 'Bread for Anabel' }] }, { id: 'e2', text: GROCERIES }]));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'nabe' }] });
  assert.equal(r.ok, true);
  assert.equal(removed(r.screens[1]!.text), 'none');
  assert.equal(
    r.screens[1]!.problems[0],
    '"nabe" is a part of the texts of 2 items, rows or groups on this screen, one inside another, so it does not say which is meant; nothing was pressed. Texts that name one of them: "Anabel at the market", "Bread for Anabel"',
  );
  // Each text offered names its own.
  const each = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Anabel at the market', nth: 1 }, { press: 'Remove', in: 'Bread for Anabel' }] });
  assert.deepEqual(each.screens.map((s) => removed(s.text)), ['none', 'e1', 'part p1']);
});

test('a part shorter than three characters names nothing', async (t) => {
  const path = writeApp(t, spendingApp([{ id: 'e1', text: CONCERT }, { id: 'e2', text: GROCERIES }]));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Gr' }] });
  assert.equal(r.ok, true);
  assert.equal(removed(r.screens[1]!.text), 'none');
  assert.match(r.screens[1]!.problems[0]!, /^no item, row or group on this screen shows "Gr"; nothing was pressed\. Texts that name one: /);
  // Three characters are enough.
  const three = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Gro' }] });
  assert.equal(removed(three.screens[1]!.text), 'e2');
});

test('a whole text wins over a row whose text holds it as a part, and nothing else is looked at', async (t) => {
  const path = writeApp(t, spendingApp([{ id: 'e1', text: CONCERT }, { id: 'e2', text: 'Concert' }, { id: 'e3', text: TICKETS }]));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'concert' }] });
  assert.deepEqual(r.screens[1]!.problems, []);
  assert.equal(removed(r.screens[1]!.text), 'e2');
  assert.equal(r.screens[1]!.after, 'press "Remove" in "concert"', 'a whole text is given as it was');
});

test('a part is plain text: characters that mean something in a pattern match only themselves', async (t) => {
  const path = writeApp(t, spendingApp([{ id: 'e1', text: CONCERT }, { id: 'e2', text: GROCERIES }, { id: 'e3', text: TICKETS }]));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: '$4 (fun)' }, { press: 'Remove', in: '(fun) 40.00' }, { press: 'Remove', in: '(.*)' }] });
  assert.deepEqual(r.screens.map((s) => removed(s.text)), ['none', 'e3', 'e1', 'e1']);
  assert.equal(r.screens[1]!.after, `press "Remove" in "${TICKETS}"`);
  assert.match(r.screens[3]!.problems[0]!, /^no item, row or group on this screen shows "\(\.\*\)"; nothing was pressed/);
});

test('a name two controls of a row named by a part share gives ready acts with the whole text, and each presses its own', async (t) => {
  const path = writeApp(t, spendingApp([{ id: 'e1', text: CONCERT }, { id: 'e2', text: GROCERIES }]));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Mark', in: 'Groceries' }] });
  const p = r.screens[1]!.problems[0]!;
  assert.match(p, /^"Mark" names 2 things in "Oct 14, 2026: Groceries \(food\) 12\.50" /);
  const ready = [...p.matchAll(/(\{"press":[^}]*\})/g)].map((m) => JSON.parse(m[1]!) as { press: string; in: string; nth: number });
  assert.deepEqual(ready, [
    { press: 'Mark', in: GROCERIES, nth: 1 },
    { press: 'Mark', in: GROCERIES, nth: 2 },
  ]);
  const followed = await look({ definition: path }, { now: NOW, acts: ready });
  assert.deepEqual(followed.screens.map((s) => removed(s.text)), ['none', 'paid e2', 'flagged e2']);
  assert.equal(followed.screens[1]!.after, `press "Mark" in "${GROCERIES}" number 1`);
});

test('a part names a row with nth too, and the line gives the whole text', async (t) => {
  const path = writeApp(t, spendingApp([{ id: 'e1', text: CONCERT }, { id: 'e2', text: GROCERIES }]));
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Mark', in: 'Concert', nth: 2 }] });
  assert.deepEqual(r.screens[1]!.problems, []);
  assert.equal(removed(r.screens[1]!.text), 'flagged e1');
  assert.equal(r.screens[1]!.after, `press "Mark" in "${CONCERT}" number 2`);
});
