/**
 * What a budget takes last. A screen's tree is cut before its problem
 * lines, so the act that ended a walk, why, and how many acts were not tried
 * are in the text at every budget a look accepts. With show "last" the last
 * screen is always printed, and the earlier screens get what it leaves, the
 * oldest left out first with one line that says how many. A screen that is
 * not printed keeps what a reader must not miss: its problem lines, the
 * questions waiting, and the presenter's diagnostics.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import type { LookAct, LookScreen } from '../src/look.ts';
import { NOT_PRINTED, unprinted } from '../src/look-fit.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A list of `n` long rows, each with a Remove button, and an Add button. */
function listApp(n: number): Record<string, unknown> {
  const items = Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `Groceries item number ${i} with a longer description` }));
  return {
    oad: '0.2',
    id: 'com.example.look-last',
    version: '1.0.0',
    meta: { name: 'Rows', description: 'Rows.' },
    uses: { catalogs: { core: CORE } },
    state: {
      items: { type: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } } } }, initial: items, scope: 'shared', description: 'Rows.' },
      count: { type: 'integer', initial: 0, description: 'Adds.' },
      removed: { type: 'string', initial: 'none', description: 'The last removed.' },
    },
    actions: {
      remove: { description: 'Removes.', input: { id: { type: 'string', description: 'Which.' } }, steps: [{ set: 'state.removed', to: '=input.id' }] },
      add: { description: 'Adds.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Rows',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`count ${state.count}`' } },
                { control: 'core:button', props: { label: 'Add' }, on: { press: { run: 'add' } } },
                {
                  control: 'core:list',
                  props: { label: 'Things', items: '=state.items', itemKey: 'id' },
                  slots: {
                    item: {
                      control: 'core:stack',
                      children: [
                        { control: 'core:text', props: { value: '=item.name' } },
                        { control: 'core:button', props: { label: 'Remove' }, on: { press: { run: 'remove', with: { id: '=item.id' } } } },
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

const lines = (text: string, pattern: RegExp): string[] => text.split('\n').filter((l) => pattern.test(l));

test('at the smallest budget, a walk that ended keeps the act it ended at, why, and how many acts were not tried, with both show values', async (t) => {
  // Each screen takes most of the smallest budget, so the screen the walk ends on is cut.
  const path = writeApp(t, listApp(6));
  const acts: LookAct[] = [{ press: 'Remove', in: 'Groceries' }, { press: 'Add' }, { press: 'Add' }];
  for (const show of ['all', 'last'] as const) {
    const r = await look({ definition: path }, { now: NOW, maxChars: 2000, acts, show });
    const text = lookText(r);
    assert.ok(text.length <= 2000, `${show}: ${text.length}`);
    assert.equal(r.actsNotTried, 2, show);
    assert.match(text, /\nscreen 2: press "Remove" in "Groceries"\n/, `${show}: ${text}`);
    assert.match(text, /\n {2}problem: "Groceries" is a part of the texts of 6 items, rows or groups on this screen, so it does not say which is meant; nothing was pressed\./, `${show}: ${text}`);
    assert.match(text, /\n {2}problem: the 2 acts after this one were not tried; correct this act and run again\n/, show);
    // What was cut is said in the note.
    assert.ok(r.notes.some((n) => n.startsWith('to keep the look within maxChars (2000 characters in all), these were left out: ')), `${show}: ${r.notes.join('\n')}`);
  }
});

test('a screen that reaches the budget has its tree cut and keeps its problem lines', async (t) => {
  const path = writeApp(t, listApp(20));
  const r = await look({ definition: path }, { now: NOW, maxChars: 6000, acts: [{ press: 'Remove', in: 'item number 1 ' }, { press: 'Add' }] });
  const text = lookText(r);
  assert.ok(text.length <= 6000);
  assert.match(text, /\n {2}\[cut\]\n {2}problem: "item number 1 " is a part of[^\n]*\n {2}problem: the 1 act after this one was not tried; correct this act and run again\n/, text);
});

test('show "last" always prints the last screen: forty acts at the smallest budget, and the earlier screens it leaves room for', async (t) => {
  const path = writeApp(t, listApp(1));
  for (const [n, maxChars] of [[40, 2000], [20, 2000], [40, 4000]] as const) {
    const acts: LookAct[] = Array.from({ length: n }, () => ({ press: 'Add' }));
    const r = await look({ definition: path }, { now: NOW, maxChars, acts, show: 'last' });
    const text = lookText(r);
    assert.ok(text.length <= maxChars, `${n} acts at ${maxChars}: ${text.length}`);
    // The last screen, whole, with its tree.
    assert.match(text, new RegExp(`\\nscreen ${n + 1}: press "Add"\\n {2}drawn as a card\\n {2}view home "Rows"\\n[\\s\\S]*"count ${n}"`), `${n} acts at ${maxChars}`);
    assert.equal(lines(text, /^ {2}view home /).length, 1);
    // The oldest earlier screens are left out, and one line says how many; the rest are each a line and their short form.
    const kept = lines(text, /^screen \d+: /).map((l) => Number(/^screen (\d+):/.exec(l)![1]));
    const first = kept[0]!;
    assert.deepEqual(kept, Array.from({ length: n + 2 - first }, (_, i) => first + i), 'the screens kept are the latest, in order');
    assert.ok(first > 1, 'some earlier screens were left out');
    assert.deepEqual(lines(text, /^\(screens? /), [first === 2 ? '(screen 1 is left out to keep the look within maxChars)' : `(screens 1 to ${first - 1} are left out, ${first - 1} in all, to keep the look within maxChars)`]);
    assert.equal(lines(text, /^ {2}\(not printed: with show "last"/).length, n + 1 - first);
    // The result gives the number of the first screen after those left out.
    assert.equal(r.screens[0]!.number, first);
    assert.equal(r.screens.length, n + 2 - first);
    assert.ok(r.notes.some((x) => x.includes(`${first - 1} earlier screen`)), r.notes.join('\n'));
  }
});

test('a screen not printed keeps the presenter\'s diagnostics', async (t) => {
  const definition = listApp(3);
  // Two items of the list share an id, which the presenter reports in its diagnostics.
  (definition['state'] as Record<string, { initial: unknown }>)['items']!.initial = [{ id: 'a', name: 'One' }, { id: 'a', name: 'Two' }, { id: 'b', name: 'Three' }];
  const path = writeApp(t, definition);
  const acts: LookAct[] = [{ press: 'Remove', in: 'Three' }, { press: 'Remove', in: 'One' }];
  const all = await look({ definition: path }, { now: NOW, acts });
  const last = await look({ definition: path }, { now: NOW, acts, show: 'last' });
  const repeated = /^ {4}view\.key: 1 item\(s\) repeat the "id" of an earlier item/;
  // Every screen shows the repeated id: printed whole, and in the short forms too.
  assert.equal(lines(lookText(all), repeated).length, 3, lookText(all));
  // The screens before the last, each with its line, the line in place of its tree, and its diagnostics.
  assert.match(lookText(last), /\nscreen 2: press "Remove" in "Three"\n {2}\(not printed[^\n]*\n {2}diagnostics:\n {4}view\.key: 1 item\(s\) repeat the "id" of an earlier item/, lookText(last));
  assert.equal(lines(lookText(last), repeated).length, 3);
});

test('the short form of a screen keeps its problem lines, questions, diagnostics and the end of the session, each bounded, and is the same when taken again', () => {
  const tree = Array.from({ length: 50 }, (_, i) => `- paragraph (text) "line ${i}"`);
  const questions = Array.from({ length: 6 }, (_, i) => `question q${i}: confirm reset at button (button) "Reset" input {"x":"${'y'.repeat(800)}"}`);
  const diagnostics = Array.from({ length: 12 }, (_, i) => `  view.key: diagnostic ${i} ${'d'.repeat(800)}`);
  const screen: LookScreen = { after: 'press "Go"', text: ['session ended (access)', 'view home "Home"', ...tree, ...questions, 'diagnostics:', ...diagnostics].join('\n'), problems: ['p1', 'p2'] };
  const short = unprinted(screen);
  const got = short.text.split('\n');
  assert.equal(got[0], NOT_PRINTED);
  assert.equal(got[1], 'session ended (access)');
  assert.equal(got.filter((l) => l.startsWith('question ')).length, 4);
  assert.ok(got.includes('and 2 more questions'));
  assert.equal(got.filter((l) => l.startsWith('  view.key: ')).length, 8);
  assert.equal(got.at(-1), '  and 4 more');
  assert.ok(got.every((l) => l.length <= 500), 'each line is cut');
  assert.ok(!got.some((l) => l.includes('paragraph')), 'the tree is not kept');
  assert.deepEqual(short.problems, ['p1', 'p2']);
  assert.deepEqual(unprinted(short), short);
});
