/**
 * The look's step that moves an item from one list to another, as the
 * item's Move menu on the page does: the list by its label, the item by its
 * row, and the list it goes to by the label the menu names it by.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { lookOptionsOf } from '../src/server-input.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A board of three lists of one move group, "Done" taking at most two cards, a card without a key of its own, and a list that moves nothing. */
function board(): Record<string, unknown> {
  const card = (id: string, title: string, column: string): Record<string, unknown> => ({ id, ref: id, title, column });
  return {
    oad: '0.2',
    id: 'com.example.look-board',
    version: '1.0.0',
    meta: { name: 'Look board', description: 'A board for the look to move cards on.' },
    uses: { catalogs: { core: CORE } },
    types: { Card: { type: 'object', additionalProperties: false, required: ['id', 'title', 'column'], properties: { id: { type: 'string' }, ref: { type: 'string' }, title: { type: 'string' }, column: { type: 'string' } } } },
    state: {
      cards: { type: 'Card[]', key: 'id', conflict: 'merge', initial: [card('c1', 'Write the notes', 'todo'), { id: 'p1', title: 'Read the rules', column: 'todo' }, card('c2', 'Fix the load', 'doing'), card('c3', 'Ship the beta', 'done')] },
      notes: { type: 'string[]', initial: ['A plain line'] },
    },
    actions: {
      moveCard: {
        description: 'Move a card to another list.',
        input: { id: { type: 'string', description: 'Which card.' }, column: { type: 'string', description: 'Where it goes.' } },
        require: [{ message: 'Done holds two cards at most.', that: "input.column != 'done' || state.cards.count(c, c.column == 'done') < 2" }],
        steps: [{ set: 'state.cards[id=input.id].column', to: '=input.column' }],
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Board',
            body: {
              control: 'core:stack',
              children: [
                ...[
                  ['To do', 'todo'],
                  ['Doing', 'doing'],
                  ['Done', 'done'],
                ].map(([label, column]) => ({
                  control: 'core:list',
                  props: { label, moveGroup: 'cards', itemKey: 'ref', items: `=state.cards.filter(c, c.column == '${column}')` },
                  on: { move: { run: 'moveCard', with: { id: '=event.item.id', column } } },
                  slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
                })),
                { control: 'core:list', props: { label: 'Notes', items: '=state.notes' }, slots: { item: { control: 'core:text', props: { value: '=item' } } } },
              ],
            },
          },
        },
      },
    },
  };
}

test('a move step moves the item through its Move menu: the list it lands in raises move, and the next screen shows the item there', async (t) => {
  const r = await look({ definition: writeApp(t, board()) }, { now: NOW, acts: [{ move: 'To do', row: 1, to: 'Doing' }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], []], lookText(r));
  assert.equal(r.screens[1]!.after, 'move row 1 of "To do" to "Doing"');
  assert.match(r.screens[1]!.text, /list \(list\) "Doing" 2 item\(s\)[^\n]*\n(?:[^\n]*\n)*?[^\n]*"Write the notes"/);
  assert.doesNotMatch(r.screens[1]!.text.split('"Doing"')[0]!, /"Write the notes"/, 'gone from To do');
});

test('a move the app refuses is told as a refusal, and the walk goes on', async (t) => {
  const r = await look({ definition: writeApp(t, board()) }, { now: NOW, acts: [{ move: 'Doing', row: 1, to: 'Done' }, { move: 'To do', row: 1, to: 'Done' }, { move: 'To do', row: 1, to: 'Doing' }] });
  assert.deepEqual(r.screens[1]!.problems, []);
  // The app's words are shown at the list the card was sent to, as the page shows them.
  assert.deepEqual(r.screens[2]!.problems, ['moving row 1 of "To do" to "Done" was refused: "Done holds two cards at most."', 'list (list) "Done" shows an error in the app\'s words: "Done holds two cards at most."'], lookText(r));
  assert.equal(r.screens.length, 4, 'the walk went on');
  assert.equal(r.screens[3]!.problems.some((p) => p.includes('was refused')), false);
  assert.match(r.screens[3]!.text, /"Doing" 1 item\(s\)/);
});

test('a move the page does not offer says what it offers instead, does nothing, and ends the walk', async (t) => {
  const path = writeApp(t, board());
  const cases: [LookAct, RegExp][] = [
    [{ move: 'To do', row: 1, to: 'Later' }, /^the Move menu of row 1 of "To do" names no list "Later"; nothing was moved; the menu offers: "Move to Doing", "Move to Done"$/],
    [{ move: 'To do', row: 1, to: 'To do' }, /^the Move menu of row 1 of "To do" names no list "To do"; nothing was moved; the menu offers: "Move to Doing", "Move to Done"$/],
    [{ move: 'To do', row: 2, to: 'Doing' }, /^row 2 of "To do" has no key of its own, so the page shows no Move control on it; nothing was moved; the rows that can be moved are 1$/],
    [{ move: 'To do', row: 3, to: 'Doing' }, /^no such row: "To do" shows 2 rows on this screen, so there is no row 3; nothing was moved$/],
    [{ move: 'Notes', row: 1, to: 'Doing' }, /^"Notes" does not let a person move its items: the page shows no Move control on them; nothing was moved; the lists on this screen whose items can be moved are: "To do", "Doing", "Done"$/],
    [{ move: 'Nowhere', row: 1, to: 'Doing' }, /^no list called "Nowhere" is on this screen; nothing was moved; the lists on this screen are: /],
  ];
  for (const [act, why] of cases) {
    const r = await look({ definition: path }, { now: NOW, acts: [act, { move: 'To do', row: 1, to: 'Doing' }] });
    assert.equal(r.screens.length, 2, JSON.stringify(act));
    assert.match(r.screens[1]!.problems[0]!, why, JSON.stringify(act));
    assert.match(r.screens[1]!.problems[1]!, /^the 1 act after this one was not tried/);
  }
});

test('the move act\'s shape is checked before the look runs', () => {
  assert.equal(lookOptionsOf({ acts: [{ move: 'To do', row: 1, to: 'Done' }] }).ok, true);
  assert.equal(lookOptionsOf({ acts: [{ move: 'To do', row: 1, to: 'Done', nth: 2 }] }).ok, true);
  for (const [act, why] of [
    [{ move: 'To do', row: 1 }, /a move act is \{ "move": "To do", "row": 2, "to": "Done" \}/],
    [{ move: 'To do', row: 0, to: 'Done' }, /row must be a whole number from 1 to/],
    [{ move: 'To do', row: 1, to: 3 }, /to names the list the item goes to by its label, as a text/],
    [{ move: 'To do', row: 1, to: 'Done', in: 'x' }, /a move act is/],
  ] as const) {
    const c = lookOptionsOf({ acts: [act] });
    assert.equal(c.ok, false, JSON.stringify(act));
    assert.match((c as { message: string }).message, why);
  }
});
