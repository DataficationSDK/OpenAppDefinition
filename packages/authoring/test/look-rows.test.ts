/**
 * A table row is named by the text of one of its cells, whole or as a part
 * by the rules for parts, when exactly one row shows it; and still by the
 * text of the whole row. When several rows show it, the problem line names
 * them as rows, each with an act that presses it alone. The line of the act
 * gives the cell's whole text and the row it is in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** Claims in a table; picking a row keeps its id. */
function claimsApp(): Record<string, unknown> {
  const claims = [
    { id: 'c1', who: 'Ben', day: '2026-11-20', what: 'Balls for practice', amount: 42.5 },
    { id: 'c2', who: 'Ben', day: '2026-11-21', what: 'Nets', amount: 10 },
    { id: 'c3', who: 'Ana', day: '2026-11-20', what: 'Bibs for the team', amount: 7 },
  ];
  return {
    oad: '0.2',
    id: 'com.example.look-rows',
    version: '1.0.0',
    meta: { name: 'Claims', description: 'Claims.' },
    uses: { catalogs: { core: CORE } },
    state: {
      claims: { type: { type: 'array', items: { type: 'object' } }, initial: claims, description: 'Claims.' },
      picked: { type: 'string', initial: 'none', description: 'The claim picked.' },
    },
    actions: { pick: { description: 'Picks a claim.', input: { id: { type: 'string', description: 'Which.' } }, steps: [{ set: 'state.picked', to: '=input.id' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Claims',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`picked ${state.picked}`' } },
                {
                  control: 'core:table',
                  props: { label: 'Waiting', items: '=state.claims', columns: [{ field: 'who', label: 'Who' }, { field: 'day', label: 'Day' }, { field: 'what', label: 'For' }, { field: 'amount', label: 'Amount' }] },
                  on: { select: { run: 'pick', with: { id: '=event.item.id' } } },
                },
              ],
            },
          },
        },
      },
    },
  };
}

async function picked(path: string, act: LookAct): Promise<{ picked: string | undefined; after: string; problems: string[] }> {
  const r = await look({ definition: path }, { now: NOW, acts: [act] });
  const s = r.screens[1]!;
  return { picked: /"picked (\w+)"/.exec(s.text)?.[1], after: s.after, problems: s.problems };
}

test('a row is pressed by the text of any one of its cells, and by the text of the whole row as before', async (t) => {
  const path = writeApp(t, claimsApp());
  assert.deepEqual(await picked(path, { press: 'Balls for practice' }), { picked: 'c1', after: 'press "Balls for practice" (the row "Ben | 2026-11-20 | Balls for practice | 42.5")', problems: [] });
  assert.equal((await picked(path, { press: 'Nets' })).picked, 'c2');
  assert.equal((await picked(path, { press: '42.5' })).picked, 'c1', 'a number cell, as the screen prints it');
  assert.equal((await picked(path, { press: 'Ana' })).picked, 'c3', 'the first cell, as before');
  assert.deepEqual(await picked(path, { press: 'Ben | 2026-11-21 | Nets | 10' }), { picked: 'c2', after: 'press "Ben | 2026-11-21 | Nets | 10"', problems: [] });
});

test('a part of the text of one cell names the one row that shows it, and the line gives the whole text', async (t) => {
  const path = writeApp(t, claimsApp());
  assert.deepEqual(await picked(path, { press: 'balls' }), { picked: 'c1', after: 'press "Balls for practice" (the row "Ben | 2026-11-20 | Balls for practice | 42.5")', problems: [] });
  assert.equal((await picked(path, { press: 'Bibs' })).picked, 'c3');
  // Shorter than three characters, a part names nothing.
  assert.match((await picked(path, { press: 'Ne' })).problems[0]!, /^nothing called "Ne" can be pressed on this screen/);
});

test('a cell text or a part that several rows show presses nothing, and the problem line offers each row by an act that presses it', async (t) => {
  const path = writeApp(t, claimsApp());
  for (const [act, start] of [
    [{ press: 'Ben' }, '"Ben" is the text of a cell in 2 rows on this screen, so it does not say which row is meant; nothing was pressed. Say which: '],
    [{ press: 'for' }, '"for" is a part of the text of a cell in 2 rows on this screen, so it does not say which row is meant; nothing was pressed. Say which: '],
    [{ press: '2026-11-20' }, '"2026-11-20" is the text of a cell in 2 rows on this screen, so it does not say which row is meant; nothing was pressed. Say which: '],
  ] as [LookAct, string][]) {
    const r = await picked(path, act);
    assert.equal(r.picked, 'none', JSON.stringify(act));
    const problem = r.problems[0]!;
    assert.ok(problem.startsWith(start), problem);
    assert.match(problem, / for the row "[^"]+"/);
    const ready = [...problem.matchAll(/(\{"press":[^}]*\})/g)].map((m) => JSON.parse(m[1]!) as LookAct);
    assert.equal(ready.length, 2, problem);
    const reached = await Promise.all(ready.map(async (a) => (await picked(path, a)).picked));
    assert.equal(new Set(reached).size, 2, `${problem}: ${reached.join(', ')}`);
    assert.ok(reached.every((x) => x !== 'none'), `${problem}: ${reached.join(', ')}`);
  }
  // nth picks among the rows, in the order the screen prints them.
  assert.equal((await picked(path, { press: 'Ben', nth: 2 })).picked, 'c2');
});

test('in by the text of one cell names its row, and several rows are offered as rows with ready acts', async (t) => {
  const definition = claimsApp();
  // A Pick button in a cell of its own, so that a row holds a control.
  const table = ((definition['surfaces'] as Record<string, Record<string, Record<string, Record<string, { children: Record<string, unknown>[] }>>>>)['visual']!['views']!['home']!['body']!.children[1]!);
  table['props'] = { ...(table['props'] as Record<string, unknown>), columns: [{ field: 'who', label: 'Who' }, { field: 'what', label: 'For' }, { field: 'id', label: 'Pick', format: 'custom' }] };
  table['slots'] = { cell: { control: 'core:button', props: { label: 'Pick' }, on: { press: { run: 'pick', with: { id: '=item.id' } } } } };
  delete table['on'];
  const path = writeApp(t, definition);
  assert.equal((await picked(path, { press: 'Pick', in: 'Nets' })).picked, 'c2');
  assert.equal((await picked(path, { press: 'Pick', in: 'Bibs' })).picked, 'c3');
  const r = await picked(path, { press: 'Pick', in: 'Ben' });
  assert.equal(r.picked, 'none');
  assert.match(r.problems[0]!, /^"Ben" is shown by 2 rows on this screen, so it does not say which row is meant; nothing was pressed\. Say which: \{"press":"Pick","in":"[^"]+"\} for the row "Ben \| Balls for practice[^"]*", \{"press":"Pick","in":"[^"]+"\} for the row "Ben \| Nets[^"]*"$/, r.problems[0]);
  const ready = [...r.problems[0]!.matchAll(/(\{"press":[^}]*\})/g)].map((m) => JSON.parse(m[1]!) as LookAct);
  assert.deepEqual(await Promise.all(ready.map(async (a) => (await picked(path, a)).picked)), ['c1', 'c2']);
});
