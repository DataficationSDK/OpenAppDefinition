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

/** A table of rows as given, each row picked by its id. */
function tableApp(rows: Record<string, unknown>[], fields: string[]): Record<string, unknown> {
  const app = claimsApp();
  (app['state'] as Record<string, { initial: unknown }>)['claims']!.initial = rows;
  const body = (app['surfaces'] as { visual: { views: { home: { body: { children: Record<string, unknown>[] } } } } }).visual.views.home.body;
  body.children[1] = { control: 'core:table', props: { label: 'Waiting', items: '=state.claims', columns: fields.map((f) => ({ field: f, label: f.toUpperCase() })) }, on: { select: { run: 'pick', with: { id: '=event.item.id' } } } };
  return app;
}

/** The ready acts of a problem line: each JSON object it writes outside its quoted texts. */
function readyIn(line: string): LookAct[] {
  return [...line.matchAll(/(\{"(?:press|set)":(?:"(?:[^"\\]|\\.)*"|[^{}"])*\}) for /g)].map((m) => JSON.parse(m[1]!) as LookAct);
}

test('rows that only a part of their long cells names are each offered by an act that was read back and presses that row, never by an act that does not work', async (t) => {
  const long = 'L'.repeat(90);
  const rows = [{ id: 'c1', a: `shared part one ${long}`, b: `${long}1` }, { id: 'c2', a: `shared part two ${long}`, b: `${long}2` }];
  // With a key of its own, a row is offered by its key.
  const keyed = writeApp(t, tableApp(rows, ['a', 'b']));
  const r = await picked(keyed, { press: 'shared part' });
  assert.match(r.problems[0]!, /^"shared part" is a part of the text of a cell in 2 rows on this screen, so it does not say which row is meant; nothing was pressed\. Say which: \{"press":"shared part","in":"c1"\} for the row "shared part one L+\.\.\.", \{"press":"shared part","in":"c2"\} for the row "shared part two L+\.\.\."$/, r.problems[0]);
  assert.deepEqual(await Promise.all(readyIn(r.problems[0]!).map(async (a) => (await picked(keyed, a)).picked)), ['c1', 'c2']);
  // A name so long that no act with in is short enough to offer: the line says so, and offers the rows by their number, as many as the line holds whole.
  const shared = `shared part ${'S'.repeat(56)}`;
  const many = writeApp(t, tableApp([{ id: 'c1', a: `${shared} one ${long}`, b: `${long}1` }, { id: 'c2', a: `${shared} two ${long}`, b: `${long}2` }], ['a', 'b']));
  const n = await picked(many, { press: shared });
  assert.match(n.problems[0]!, new RegExp(`nothing was pressed\\. The rows cannot be told apart by a text short enough to offer, so each is offered by its number\\. Say which: \\{"press":"${shared}","nth":1\\} for the row "${shared} one L+\\.\\.\\.", and 1 more rows$`), n.problems[0]);
  assert.ok(n.problems[0]!.length <= 500);
  assert.deepEqual(await Promise.all([...readyIn(n.problems[0]!), { press: shared, nth: 2 }].map(async (a) => (await picked(many, a)).picked)), ['c1', 'c2']);
});

test('nth counts rows where the name is the text of a cell, and says there is no such number when fewer rows show it', async (t) => {
  const twins = writeApp(t, tableApp([{ id: 'c1', a: 'Open', b: 'OPEN' }, { id: 'c2', a: 'OPEN', b: 'x' }], ['a', 'b']));
  const second = await picked(twins, { press: 'open', nth: 2 });
  assert.deepEqual(second, { picked: 'c2', after: 'press "open" (the row "OPEN | x") number 2', problems: [] });
  assert.equal((await picked(twins, { press: 'open', nth: 1 })).picked, 'c1');
  const one = writeApp(t, tableApp([{ id: 'c1', a: 'Open', b: 'OPEN' }, { id: 'c2', a: 'z', b: 'x' }], ['a', 'b']));
  assert.deepEqual(await picked(one, { press: 'open', nth: 2 }), { picked: 'none', after: 'press "open" number 2', problems: ['"open" is shown by a cell in 1 row on this screen, so there is no number 2; nothing was pressed'] });
  // A part counts rows too.
  const parts = writeApp(t, tableApp([{ id: 'c1', a: 'Balls one', b: 'balls two' }, { id: 'c2', a: 'Balls three', b: 'x' }], ['a', 'b']));
  assert.equal((await picked(parts, { press: 'balls', nth: 2 })).picked, 'c2');
});
