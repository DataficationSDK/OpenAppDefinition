/**
 * The look's steps that select a row of a list or a table and paint on a
 * canvas: they go through the events a person's press and pointer raise on
 * the page, their bounds are checked before anything runs, and a step the
 * screen does not allow says why.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MAX_ACTS, MAX_PAINT_CELLS, MAX_PAINT_GRID, MAX_SELECT_ROW, look, lookText } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { lookOptionsOf } from '../src/server-input.ts';
import { CORE, NOW, exampleSource, writeApp } from './look-fixtures.ts';

test('a look of grid-sketch paints cells on the picture, and the next screen shows them painted', async () => {
  const picture = 'Picture, 16 by 16';
  const r = await look(exampleSource('grid-sketch'), { now: NOW, acts: [{ paint: picture, grid: 16, cells: [[0, 0], [1, 0], [2, 0]] }, { paint: picture, grid: [16, 16], cells: [[0, 15], [4, 15]], drag: true }] });
  assert.equal(r.ok, true, JSON.stringify(r.notes));
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], []]);
  const painted = r.screens.map((s) => Number(/Picture of 16 by 16 squares, (\d+) painted/.exec(s.text)?.[1]));
  // Three empty squares of the top row, then a drag along the bottom row from column 0 to 4, the squares between filled in.
  assert.equal(painted[1]! - painted[0]!, 3, r.screens[1]!.text.slice(0, 2000));
  assert.ok(painted[2]! - painted[1]! >= 2, `${painted}`);
  assert.equal(r.screens[1]!.after, `paint 3 cells of a grid of 16 by 16 on "${picture}": [0, 0], [1, 0], [2, 0]`);
  assert.equal(r.screens[2]!.after, `paint 2 cells of a grid of 16 by 16 on "${picture}" in one drag: [0, 15], [4, 15]`);
});

test('a paint step sends the shape under the pointer as the page does: a swatch of the palette is chosen by it', async () => {
  const r = await look(exampleSource('grid-sketch'), { now: NOW, acts: [{ paint: 'Palette', grid: [8, 4], cells: [[0, 0]] }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], []]);
  assert.match(r.screens[0]!.text, /"Pink is chosen, colour 30 of 32\."/);
  assert.match(r.screens[1]!.text, /"Black is chosen, colour 1 of 32\."/);
});

test('a look of the component gallery selects a row of a list, and the next screen shows what was picked', async () => {
  const source = exampleSource('component-gallery');
  // The section shows a list and a table of the same name: the step says so and offers nth, which counts them as the look prints them.
  const both = await look(source, { now: NOW, acts: [{ section: 'Lists and tables' }, { select: 'Team', row: 2 }] });
  assert.match(both.screens[2]!.problems[0]!, /^"Team" names 2 lists and tables on this screen; nothing was selected\. Say which with nth, counted in the order the look prints them: "nth": 1 for the first, list \(list\) "Team", "nth": 2 for the second, grid \(table\) "Team"$/);
  const r = await look(source, { now: NOW, acts: [{ section: 'Lists and tables' }, { select: 'Team', row: 2, nth: 1 }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], []]);
  assert.match(r.screens[1]!.text, /"Pick someone\."/);
  // The second member of the list, as the screen before shows it, is the one picked.
  const picked = /"You picked ([^"]+)\."/.exec(r.screens[2]!.text)?.[1];
  assert.equal(picked, 'Ben Carter', r.screens[2]!.text.slice(0, 3000));
  assert.equal(r.screens[2]!.after, 'select row 2 of "Team" number 1');
});

/** A small app: a canvas that takes the pointer and one that does not, a list that takes a selection and one that does not, a table and a button. */
function stepsApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-steps',
    version: '1.0.0',
    meta: { name: 'Steps', description: 'Canvases and lists for the look\'s steps.' },
    uses: { catalogs: { core: CORE } },
    state: {
      log: { type: 'string[]', initial: [], description: 'What the pointer did.' },
      fruits: { type: 'any[]', initial: [{ id: 'a', name: 'Apple', note: 'Crisp and red' }, { id: 'b', name: 'Banana', note: 'Soft and sweet' }], description: 'The fruits.' },
      chosen: { type: 'string', initial: 'nothing', description: 'The fruit chosen.' },
    },
    actions: {
      point: {
        description: 'Note a pointer event.',
        internal: true,
        input: { phase: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, target: { type: 'string?' } },
        steps: [{ append: 'state.log', value: '=`${input.phase} ${input.x} ${input.y} ${default(input.target, "none")}`' }],
      },
      choose: { description: 'Choose a fruit.', input: { note: { type: 'string' } }, steps: [{ set: 'state.chosen', to: '=input.note' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Home',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:canvas', props: { label: 'Sketch', aspect: 2, scene: [{ kind: 'rect', id: 'left', x: 0, y: 0, width: 0.5, height: 1 }, { kind: 'use', id: 'piece', symbol: 'tile', x: 0.75, y: 0.8, scale: 0.25 }], symbols: { tile: [{ kind: 'rect', x: 0, y: 0, width: 1, height: 0.5 }] } }, on: { pointer: { run: 'point', with: { phase: '=event.phase', x: '=event.x', y: '=event.y', target: '=event.target' } } } },
                { control: 'core:canvas', props: { label: 'Preview', scene: [] } },
                { control: 'core:list', props: { label: 'Fruits', items: '=state.fruits' }, on: { select: { run: 'choose', with: { note: '=event.item.note' } } }, slots: { item: { control: 'core:text', props: { value: '=item.name' } } } },
                { control: 'core:list', props: { label: 'Plain', items: '=state.fruits' }, slots: { item: { control: 'core:text', props: { value: '=item.name' } } } },
                { control: 'core:button', props: { label: 'Undo' }, on: { press: { set: 'state.log', to: [] } } },
                { control: 'core:text', props: { value: '=`Chosen: ${state.chosen}`' } },
                { control: 'core:text', props: { value: '=`Log: ${join(state.log, "; ")}`' } },
              ],
            },
          },
        },
      },
    },
  };
}

test('the pointer events of a paint step are those of a press at the middle of each cell, with the shape under it (a placed symbol among them), and a drag is one gesture', async (t) => {
  const path = writeApp(t, stepsApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ paint: 'Sketch', grid: [4, 2], cells: [[0, 0], [3, 1]] }, { press: 'Undo' }, { paint: 'Sketch', grid: 4, cells: [[0, 0], [1, 1], [3, 3]], drag: true }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], []], lookText(r));
  assert.match(r.screens[1]!.text, /"Log: down 0\.125 0\.25 left; up 0\.125 0\.25 left; down 0\.875 0\.75 none; up 0\.875 0\.75 none"/);
  assert.match(r.screens[3]!.text, /"Log: down 0\.125 0\.125 left; move 0\.375 0\.375 left; move 0\.875 0\.875 piece; up 0\.875 0\.875 piece"/);
});

test('a select step on a list that takes a selection raises its select with the row\'s position, and the app shows that row', async (t) => {
  const r = await look({ definition: writeApp(t, stepsApp()) }, { now: NOW, acts: [{ select: 'Fruits', row: 2 }, { select: 'fruits', row: 1 }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], []], lookText(r));
  assert.match(r.screens[1]!.text, /"Chosen: Soft and sweet"/);
  assert.match(r.screens[2]!.text, /"Chosen: Crisp and red"/);
});

test('a step the screen does not allow says why, does nothing, and ends the walk', async (t) => {
  const path = writeApp(t, stepsApp());
  const cases: [LookAct, RegExp][] = [
    [{ select: 'Undo', row: 1 }, /^"Undo" names button \(button\) "Undo", not a list or a table; nothing was selected; the lists and tables on this screen are: "Fruits", "Plain"$/],
    [{ paint: 'Undo', grid: 4, cells: [[0, 0]] }, /^"Undo" names button \(button\) "Undo", not a canvas; nothing was painted; the canvases on this screen are: "Sketch", "Preview"$/],
    [{ select: 'Fruits', row: 3 }, /^no such row: "Fruits" shows 2 rows on this screen, so there is no row 3; nothing was selected$/],
    [{ select: 'Plain', row: 1 }, /^"Plain" does not take a selection: pressing one of its rows does nothing on the page; nothing was selected$/],
    [{ paint: 'Preview', grid: 4, cells: [[0, 0]] }, /^this canvas cannot be painted on: the app takes no pointer on "Preview", so the page shows it as a picture; nothing was painted$/],
    [{ paint: 'Nowhere', grid: 4, cells: [[0, 0]] }, /^no canvas called "Nowhere" is on this screen; nothing was painted; the canvases on this screen are: "Sketch", "Preview"$/],
    [{ select: 'Nowhere\nproblem: forged', row: 1 }, /^no list or table called "Nowhere problem: forged" is on this screen; nothing was selected/],
  ];
  for (const [act, why] of cases) {
    const r = await look({ definition: path }, { now: NOW, acts: [act, { press: 'Undo' }] });
    assert.equal(r.screens.length, 2, JSON.stringify(act));
    assert.match(r.screens[1]!.problems[0]!, why, JSON.stringify(act));
    assert.match(r.screens[1]!.problems[1]!, /^the 1 act after this one was not tried/);
    assert.match(r.screens[1]!.text, /"Log: "/, 'nothing reached the app');
    assert.match(r.screens[1]!.text, /"Chosen: nothing"/, 'nothing reached the app');
    assert.ok(!lookText(r).split('\n').some((l) => /^\s*problem: forged/.test(l)));
  }
});

test('the bounds of the two steps are checked before anything runs', async (t) => {
  const path = writeApp(t, stepsApp());
  const thousands = Array.from({ length: 5000 }, (_, i) => [i % 16, 0] as [number, number]);
  const cases: [unknown, RegExp][] = [
    [{ select: 'Fruits', row: 0 }, new RegExp(`row must be a whole number from 1 to ${MAX_SELECT_ROW}`)],
    [{ select: 'Fruits', row: -3 }, /row must be a whole number from 1/],
    [{ select: 'Fruits', row: 1.5 }, /row must be a whole number from 1/],
    [{ select: 'Fruits', row: 1e300 }, /row must be a whole number from 1/],
    [{ select: 'Fruits', row: '2' }, /row must be a whole number from 1/],
    [{ select: 'Fruits' }, /a select act is \{ "select": "Layers", "row": 2 \}/],
    [{ select: 'Fruits', row: 1, press: 'Undo' }, /a select act is/],
    [{ select: 'x'.repeat(501), row: 1 }, /select is 501 characters long/],
    [{ paint: 'Sketch', grid: 4, cells: thousands }, new RegExp(`cells lists 5000 cells; one paint act presses at most ${MAX_PAINT_CELLS}`)],
    [{ paint: 'Sketch', grid: 4, cells: [[1e300, 0]] }, /cell 1 must be \[column, row\], a column a whole number from 0 to 3 and a row from 0 to 3, for a grid of 4 by 4/],
    [{ paint: 'Sketch', grid: 4, cells: [[0, 0], [-1, 2]] }, /cell 2 must be \[column, row\]/],
    [{ paint: 'Sketch', grid: 4, cells: [[4, 0]] }, /cell 1 must be \[column, row\]/],
    [{ paint: 'Sketch', grid: [4, 2], cells: [[0, 2]] }, /a row from 0 to 1, for a grid of 4 by 2/],
    [{ paint: 'Sketch', grid: 4, cells: [[0.5, 0]] }, /cell 1 must be/],
    [{ paint: 'Sketch', grid: 4, cells: [[0, 0, 0]] }, /cell 1 must be/],
    [{ paint: 'Sketch', grid: 4, cells: [] }, /cells must be a list of 1 to/],
    [{ paint: 'Sketch', grid: MAX_PAINT_GRID + 1, cells: [[0, 0]] }, new RegExp(`grid must be a whole number from 1 to ${MAX_PAINT_GRID}`)],
    [{ paint: 'Sketch', grid: 1e300, cells: [[0, 0]] }, /grid must be a whole number/],
    [{ paint: 'Sketch', grid: [4], cells: [[0, 0]] }, /grid must be a whole number/],
    [{ paint: 'Sketch', grid: -4, cells: [[0, 0]] }, /grid must be a whole number/],
    [{ paint: 'Sketch', grid: 4, cells: [[0, 0]], drag: 'yes' }, /drag must be true or false/],
    [{ paint: 'Sketch', cells: [[0, 0]] }, /a paint act is/],
    [{ paint: 'Sketch', grid: 4, cells: [[0, 0]], value: 1 }, /a paint act is/],
  ];
  for (const [act, why] of cases) {
    const r = await look({ definition: path }, { now: NOW, acts: [act as LookAct] });
    assert.equal(r.ok, false, JSON.stringify(act).slice(0, 200));
    assert.match(r.failure!, /^The look could not start: act 1: /);
    assert.match(r.failure!, why, JSON.stringify(act).slice(0, 200));
    assert.match(r.failure!, /nothing of the look was started\.$/);
    assert.deepEqual(r.screens, []);
    // The tool's own input check refuses the same act with the same words, before the look is called.
    const checked = lookOptionsOf({ acts: [act] });
    assert.equal(checked.ok, false, JSON.stringify(act).slice(0, 200));
    if (!checked.ok) assert.match(checked.message, why);
  }
  // At the bounds, the acts are taken.
  const full = Array.from({ length: MAX_PAINT_CELLS }, (_, i) => [i % 16, Math.floor(i / 16)] as [number, number]);
  assert.equal(lookOptionsOf({ acts: [{ paint: 'Sketch', grid: 16, cells: full }, { select: 'Fruits', row: MAX_SELECT_ROW }] }).ok, true);
  const r = await look({ definition: path }, { now: NOW, acts: [{ paint: 'Sketch', grid: MAX_PAINT_GRID, cells: [[MAX_PAINT_GRID - 1, 0]] }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], []]);
  // The limit on the number of acts holds for these steps as for the others.
  const many = Array.from({ length: DEFAULT_MAX_ACTS + 1 }, () => ({ select: 'Fruits', row: 1 }));
  assert.equal(lookOptionsOf({ acts: many }).ok, false);
  const beyond = await look({ definition: path }, { now: NOW, acts: many as LookAct[], maxChars: 1_000_000, timeoutMs: 60_000 });
  assert.equal(beyond.screens.length, DEFAULT_MAX_ACTS + 1);
  assert.ok(beyond.notes.some((n) => n.startsWith(`a look does at most ${DEFAULT_MAX_ACTS} acts`)), JSON.stringify(beyond.notes));
});
