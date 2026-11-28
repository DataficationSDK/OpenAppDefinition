/**
 * A choice takes what a person sees: an option's label as well as its
 * value. A value that is neither is refused, and the problem line lists the
 * options as `label (value)`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { look } from '../src/look.ts';
import { CORE, NOW, here, writeApp } from './look-fixtures.ts';

function sizesApp(count: number): Record<string, unknown> {
  const options = [
    { value: 's1', label: 'Small' },
    { value: 's2', label: 'small' },
    { value: 'Large', label: 'Medium' },
    { value: 'l', label: 'Large' },
  ];
  for (let i = options.length; i < count; i++) options.push({ value: `o${i}`, label: `Option ${i}` });
  return {
    oad: '0.2',
    id: 'com.example.look-sizes',
    version: '1.0.0',
    meta: { name: 'Sizes', description: 'Picks a size.' },
    uses: { catalogs: { core: CORE } },
    state: { size: { type: 'string?', description: 'The size.' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Sizes',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:choice', props: { label: 'Size', options }, bind: { value: 'state.size' } },
                { control: 'core:text', props: { value: '=`size is ${default(state.size, "none")}`' } },
              ],
            },
          },
        },
      },
    },
  };
}

test('a choice takes an option by its value, then by the whole of one label, then by one label without regard to case', async (t) => {
  const r = await look(
    { definition: writeApp(t, sizesApp(4)) },
    // A value not taken ends the walk, so it comes last.
    { now: NOW, acts: [{ set: 'Size', value: 'small' }, { set: 'Size', value: 'Large' }, { set: 'Size', value: 'MEDIUM' }, { set: 'Size', value: null }, { set: 'Size', value: 'SMALL' }] },
  );
  const said = r.screens.map((s) => /"size is ([^"]*)"/.exec(s.text)?.[1]);
  assert.deepEqual(said, ['none', 's2', 'Large', 'Large', 'none', 'none']);
  assert.deepEqual(r.screens.slice(1, 5).map((s) => s.problems), [[], [], [], []], 'the whole label first; a value that is an option value is that option');
  assert.equal(r.screens[5]!.problems[0], '"Size" did not take the value: "SMALL" is neither the value nor the label of one of its options; its options are "Small" ("s1"), "small" ("s2"), "Medium" ("Large"), "Large" ("l"); nothing was written');
});

test('a value that fits no option lists at most 12 of them, and nothing is written', async (t) => {
  const r = await look({ definition: writeApp(t, sizesApp(15)) }, { now: NOW, acts: [{ set: 'Size', value: 'Huge' }] });
  assert.match(r.screens[1]!.problems[0]!, /^"Size" did not take the value: "Huge" is neither the value nor the label of one of its options; its options are "Small" \("s1"\), "small" \("s2"\), "Medium" \("Large"\), "Large" \("l"\), "Option 4" \("o4"\), .*, "Option 11" \("o11"\) and 3 more; nothing was written$/);
  const number = await look({ definition: writeApp(t, sizesApp(15)) }, { now: NOW, acts: [{ set: 'Size', value: 7 }] });
  assert.match(number.screens[1]!.problems[0]!, /^"Size" did not take the value: 7 is neither/);
  r.screens.push(...number.screens);
  assert.ok(r.screens.every((s) => s.text.includes('"size is none"')));
});

test('chores: the housemate is chosen by the name on the screen, and a name not among them lists who is', async () => {
  const r = await look(
    { definition: join(here, 'look-apps', 'chores', 'app.oad.json') },
    { now: NOW, acts: [{ press: 'Join the house' }, { press: 'Add a chore' }, { set: 'Who does it', value: 'you' }, { set: 'Who does it', value: 'Nobody' }] },
  );
  assert.deepEqual(r.screens[3]!.problems, []);
  assert.match(r.screens[3]!.text, /radiogroup \(choice\) "Who does it" value "You"/);
  assert.equal(r.screens[4]!.problems[0], '"Who does it" did not take the value: "Nobody" is neither the value nor the label of one of its options; its options are "You" ("local-user"); nothing was written');
});

test('a look names the form the page draws a choice in: a palette with each symbol or color, or why options with pictures are not one', async (t) => {
  const app = sizesApp(4) as { surfaces: { visual: { views: { home: { body: { children: unknown[] } } } } } };
  const tools = ['pointer', 'edit', 'eraser'].map((icon) => ({ value: icon, label: `The ${icon}`, icon }));
  const colors = Array.from({ length: 13 }, (_, i) => ({ value: `c${i}`, label: `Color ${i}`, swatch: 'accent' }));
  app.surfaces.visual.views.home.body.children = [
    { control: 'core:choice', props: { label: 'Tool', options: tools }, bind: { value: 'state.size' } },
    { control: 'core:choice', props: { label: 'Ink', options: colors }, bind: { value: 'state.size' } },
    { control: 'core:choice', props: { label: 'Mark', options: [...tools.slice(0, 2), { value: 'x', label: 'Plain' }] }, bind: { value: 'state.size' } },
  ];
  const r = await look({ definition: writeApp(t, app) }, { now: NOW });
  const text = r.screens[0]!.text;
  assert.match(text, /^  - radiogroup \(choice\) "Tool" symbol palette value none options "The pointer" \(pointer\), "The edit" \(edit\), "The eraser" \(eraser\) \[bound value\]$/m);
  assert.match(text, /^  - combobox \(choice\) "Ink" value none options "Color 0", .*"Color 12" \[not a palette: 13 options, at most 12\] \[bound value\]$/m);
  assert.match(text, /^  - radiogroup \(choice\) "Mark" value none options "The pointer" \(symbol pointer\), "The edit" \(symbol edit\), "Plain" \[not a palette: "Plain" has no symbol the host draws\] \[bound value\]$/m);
});
