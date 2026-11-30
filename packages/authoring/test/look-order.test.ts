/**
 * The look's move step in lists a person puts in order: `at` is the row
 * the item has after the move, `to` left out keeps the item in its own
 * list, and onto another such list without `at` it takes the first row, as
 * the page's Move menu gives it. Each move a look cannot make is refused in
 * words that say what is offered instead, and none reaches the app as a
 * move that would leave the item where it stands.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { lookOptionsOf } from '../src/server-input.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** "Priorities", a list a person orders alone; "Ideas" and "Doing", ordered lists of one group; "Review" of the group, which a person does not order; "Notes", which moves nothing. */
function app(): Record<string, unknown> {
  const card = (id: string, title: string, status: string): Record<string, unknown> => ({ id, title, status });
  const column = (label: string, status: string, ordered: boolean): Record<string, unknown> => ({
    control: 'core:list',
    props: { label, moveGroup: 'work', ...(ordered ? { reorderable: true } : {}), items: `=state.cards.filter(c, c.status == '${status}')` },
    on: {
      move: [
        { patch: 'state.cards', where: 'item.id == event.item.id', with: { status } },
        ...(ordered ? [{ set: 'state.cards', to: '=state.cards.sortBy(c, indexOf(event.order, c.id))' }] : []),
        { set: 'state.moves', to: '=state.moves + 1' },
      ],
    },
    slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
  });
  return {
    oad: '0.2',
    id: 'com.example.look-order',
    version: '1.0.0',
    meta: { name: 'Look order', description: 'Lists a person puts in order, for the look to move items in.' },
    uses: { catalogs: { core: CORE } },
    types: {
      Goal: { type: 'object', additionalProperties: false, required: ['id', 'title'], properties: { id: { type: 'string' }, title: { type: 'string' } } },
      Card: { type: 'object', additionalProperties: false, required: ['id', 'title', 'status'], properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } } },
    },
    state: {
      goals: { type: 'Goal[]', key: 'id', conflict: 'merge', initial: [{ id: 'g1', title: 'Plan the launch' }, { id: 'g2', title: 'Hire a designer' }, { id: 'g3', title: 'Write the handbook' }] },
      cards: { type: 'Card[]', key: 'id', conflict: 'merge', initial: [card('i1', 'Dark mode', 'ideas'), card('i2', 'Offline notes', 'ideas'), card('d1', 'Faster search', 'doing'), card('r1', 'Export to PDF', 'review')] },
      notes: { type: 'string[]', initial: ['A plain line'] },
      moves: { type: 'integer', initial: 0 },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Order',
            body: {
              control: 'core:stack',
              children: [
                {
                  control: 'core:list',
                  props: { label: 'Priorities', reorderable: true, items: '=state.goals' },
                  on: { move: [{ set: 'state.goals', to: '=state.goals.sortBy(g, indexOf(event.order, g.id))' }, { set: 'state.moves', to: '=state.moves + 1' }] },
                  slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
                },
                column('Ideas', 'ideas', true),
                column('Doing', 'doing', true),
                column('Review', 'review', false),
                { control: 'core:text', props: { value: '=`Moves: ${state.moves}`' } },
                { control: 'core:list', props: { label: 'Notes', items: '=state.notes' }, slots: { item: { control: 'core:text', props: { value: '=item' } } } },
              ],
            },
          },
        },
      },
    },
  };
}

/** The titles a list shows on a screen, in order: the text lines under its own line, indented further. */
function titles(text: string, label: string): string[] {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.includes(`(list) "${label}"`));
  const depth = (l: string): number => l.length - l.trimStart().length;
  const out: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (depth(line) <= depth(lines[at]!)) break;
    const m = /\(text\) "([^"]+)"/.exec(line);
    if (m !== null) out.push(m[1]!);
  }
  return out;
}

test('a list a person orders says so, and a move with at and without to puts the item at that row of its own list', async (t) => {
  const r = await look({ definition: writeApp(t, app()) }, { now: NOW, acts: [{ move: 'Priorities', row: 3, at: 1 }, { move: 'Priorities', row: 1, at: 3 }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], []], lookText(r));
  assert.match(r.screens[0]!.text, /"Priorities" 3 item\(s\) ordered by a person/);
  assert.doesNotMatch(r.screens[0]!.text, /"Review" \d item\(s\) ordered by a person/);
  assert.equal(r.screens[1]!.after, 'move row 3 of "Priorities" at row 1');
  assert.deepEqual(titles(r.screens[1]!.text, 'Priorities'), ['Write the handbook', 'Plan the launch', 'Hire a designer']);
  assert.deepEqual(titles(r.screens[2]!.text, 'Priorities'), ['Plan the launch', 'Hire a designer', 'Write the handbook']);
  assert.match(r.screens[2]!.text, /Moves: 2/);
});

test('onto another ordered list: at the row given, or the first row without at; onto a list a person does not order, no row; and back', async (t) => {
  const acts: LookAct[] = [
    { move: 'Ideas', row: 2, to: 'Doing', at: 2 },
    { move: 'Ideas', row: 1, to: 'Doing' },
    { move: 'Doing', row: 3, to: 'Review' },
    { move: 'Review', row: 1, to: 'Ideas' },
  ];
  const r = await look({ definition: writeApp(t, app()) }, { now: NOW, acts });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], [], []], lookText(r));
  assert.equal(r.screens[1]!.after, 'move row 2 of "Ideas" to "Doing" at row 2');
  assert.deepEqual(titles(r.screens[1]!.text, 'Doing'), ['Faster search', 'Offline notes']);
  assert.deepEqual(titles(r.screens[2]!.text, 'Doing'), ['Dark mode', 'Faster search', 'Offline notes']);
  assert.deepEqual(titles(r.screens[3]!.text, 'Review'), ['Export to PDF', 'Offline notes']);
  assert.deepEqual(titles(r.screens[4]!.text, 'Ideas'), ['Export to PDF']);
  assert.match(r.screens[4]!.text, /Moves: 4/);
});

test('each move a look cannot make is refused in words that say what is offered instead, and nothing reaches the app', async (t) => {
  const path = writeApp(t, app());
  const cases: [LookAct, RegExp][] = [
    [{ move: 'Priorities', row: 2, at: 2 }, /^row 2 of "Priorities" is at row 2 already, so nothing would move; nothing was moved; it can take row 1 or 3$/],
    [{ move: 'Priorities', row: 1, at: 4 }, /^there is no row 4 for it in "Priorities": after the move it can take row 1 to 3; nothing was moved$/],
    [{ move: 'Priorities', row: 4, at: 1 }, /^no such row: "Priorities" shows 3 rows on this screen, so there is no row 4; nothing was moved$/],
    [{ move: 'Ideas', row: 1, to: 'Doing', at: 3 }, /^there is no row 3 for it in "Doing": after the move it can take row 1 to 2; nothing was moved$/],
    [{ move: 'Ideas', row: 1, to: 'Review', at: 1 }, /^"Review" is not a list a person puts in order: an item moved there stands where the app puts it, so a move onto it takes no at; leave out at; nothing was moved$/],
    [{ move: 'Review', row: 1, at: 1 }, /^"Review" is not a list a person puts in order, so its items stay where the app puts them; name the list it goes to with to; nothing was moved; the Move menu of row 1 offers: "Move to Ideas", "Move to Doing"$/],
    [{ move: 'Priorities', row: 1, to: 'Ideas' }, /^the Move menu of row 1 of "Priorities" names no list "Ideas"; nothing was moved; the menu offers: another row of "Priorities" \(leave out to, and give at\)$/],
    [{ move: 'Ideas', row: 1, to: 'Later' }, /^the Move menu of row 1 of "Ideas" names no list "Later"; nothing was moved; the menu offers: another row of "Ideas" \(leave out to, and give at\), "Move to Doing", "Move to Review"$/],
    [{ move: 'Notes', row: 1, at: 1 }, /^"Notes" does not let a person move its items: the page shows no Move control on them; nothing was moved; the lists on this screen whose items can be moved are: "Priorities", "Ideas", "Doing", "Review"$/],
  ];
  for (const [act, why] of cases) {
    const r = await look({ definition: path }, { now: NOW, acts: [act, { move: 'Priorities', row: 1, at: 2 }] });
    assert.equal(r.screens.length, 2, JSON.stringify(act));
    assert.match(r.screens[1]!.problems[0]!, why, JSON.stringify(act));
    assert.match(r.screens[1]!.problems[1]!, /^the 1 act after this one was not tried/);
    assert.match(r.screens[1]!.text, /Moves: 0/);
  }
});

test('the shape of a move act with at, or without to, is checked before the look runs', () => {
  for (const act of [{ move: 'Priorities', row: 1, at: 2 }, { move: 'Ideas', row: 1, to: 'Doing', at: 1 }, { move: 'Ideas', row: 1, to: 'Doing' }]) assert.equal(lookOptionsOf({ acts: [act] }).ok, true, JSON.stringify(act));
  for (const [act, why] of [
    [{ move: 'Priorities', row: 1 }, /a move act is \{ "move": "To do", "row": 2, "to": "Done" \}, with "at" for the row it takes in a list a person puts in order, \{ "move": "Priorities", "row": 4, "at": 1 \} to put it elsewhere in its own list/],
    [{ move: 'Priorities', row: 1, at: 0 }, /at must be a whole number from 1 to/],
    [{ move: 'Priorities', row: 1, at: 1.5 }, /at must be a whole number from 1 to/],
    [{ move: 'Priorities', row: 1, at: '1' }, /at must be a whole number from 1 to/],
  ] as const) {
    const c = lookOptionsOf({ acts: [act] });
    assert.equal(c.ok, false, JSON.stringify(act));
    assert.match((c as { message: string }).message, why);
  }
});
