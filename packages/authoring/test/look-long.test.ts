/**
 * Places whose texts are longer than a line of the look gives. The line of
 * an act that named a place by a part of its text gives the text around
 * that part, with a mark where text was left out on either side, so rows
 * that begin alike are told apart. A problem line that lists several
 * places never says that a place has no text of its own when its text is
 * only too long to offer: it says so, and offers a key that names it alone.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import { placeWords } from '../src/look-run.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

const LEAD = 'Weekly team meeting notes, with the agenda, the people who came, what was decided and what is left to do for next time, ';

/** A list of notes that begin alike, each with a Remove button; and two groups with long titles that begin alike. */
function notesApp(): Record<string, unknown> {
  const items = [
    { id: 'a', name: `${LEAD}held on Monday in room A` },
    { id: 'b', name: `${LEAD}held on Tuesday in room B` },
    { id: 'c', name: `${LEAD}held on Friday in room C` },
  ];
  const group = (title: string, which: string): Record<string, unknown> => ({
    control: 'core:group',
    props: { title },
    children: [{ control: 'core:button', props: { label: 'Clear' }, on: { press: { run: 'remove', with: { id: which } } } }],
  });
  return {
    oad: '0.2',
    id: 'com.example.look-long',
    version: '1.0.0',
    meta: { name: 'Notes', description: 'Long notes.' },
    uses: { catalogs: { core: CORE } },
    state: {
      items: { type: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } } } }, initial: items, description: 'Notes.' },
      removed: { type: 'string', initial: 'none', description: 'The last removed.' },
    },
    actions: { remove: { description: 'Removes.', input: { id: { type: 'string', description: 'Which.' } }, steps: [{ set: 'state.removed', to: '=input.id' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Notes',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`removed ${state.removed}`' } },
                {
                  control: 'core:list',
                  props: { label: 'Notes', items: '=state.items', itemKey: 'id' },
                  slots: { item: { control: 'core:stack', children: [{ control: 'core:text', props: { value: '=item.name' } }, { control: 'core:button', props: { label: 'Remove' }, on: { press: { run: 'remove', with: { id: '=item.id' } } } }] } },
                },
                group(`${LEAD}the first group`, 'g1'),
                group(`${LEAD}the second group`, 'g2'),
              ],
            },
          },
        },
      },
    },
  };
}

test('the line of an act that named a long text by a part gives the text around that part, marked where text was left out', async (t) => {
  const path = writeApp(t, notesApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'Tuesday' }, { press: 'Remove', in: 'meeting notes' }] });
  assert.match(r.screens[1]!.text, /"removed b"/);
  const after = r.screens[1]!.after;
  assert.equal(after, 'press "Remove" in "... the agenda, the people who came, what was decided and what is left to do for next time, held on Tuesday in room B"');
  // A part at the start keeps the start, and is marked at the end.
  assert.equal(placeWords(`${LEAD}held on Monday in room A`, 'Weekly'), `${LEAD.slice(0, 117)}...`);
  // A part in the middle is marked on both sides, and every form is at most 120 characters.
  const middle = placeWords(`${'x'.repeat(200)} the middle ${'y'.repeat(200)}`, 'the middle');
  assert.match(middle, /^\.\.\.x+ the middle y+\.\.\.$/);
  for (const part of ['Weekly', 'Tuesday', 'room B', 'nothing like it']) assert.ok(placeWords(`${LEAD}held on Tuesday in room B`, part).length <= 120, part);
  // A text short enough is given whole.
  assert.equal(placeWords('Short text', 'text'), 'Short text');
});

test('a problem line for several places whose texts are too long to offer says so, and offers their keys', async (t) => {
  const path = writeApp(t, notesApp());
  const rows = await look({ definition: path }, { now: NOW, acts: [{ press: 'Remove', in: 'held on' }] });
  assert.match(rows.screens[1]!.problems[0]!, /^"held on" is a part of the texts of 3 items, rows or groups on this screen, so it does not say which is meant; nothing was pressed\. Texts that name one of them: "a", "b", "c"$/);
  // Groups have no key: their titles are too long to offer, and the line says that, not that they have no text.
  const groups = await look({ definition: path }, { now: NOW, acts: [{ press: 'Clear', in: 'group' }] });
  const line = groups.screens[1]!.problems[0]!;
  assert.match(line, /^"group" is a part of the texts of 2 items, rows or groups on this screen, so it does not say which is meant; nothing was pressed\. The texts of them are longer than 80 characters, too long to offer, and none has a key that names it alone; use a part of one of the texts, or nth\.$/, line);
  assert.doesNotMatch(line, /has a text of its own/);
  const second = await look({ definition: path }, { now: NOW, acts: [{ press: 'Clear', in: 'second group' }] });
  assert.match(second.screens[1]!.text, /"removed g2"/);
  assert.ok(second.screens[1]!.after.endsWith('the second group"'));
  assert.ok(second.screens[1]!.after.startsWith('press "Clear" in "...'));
});
