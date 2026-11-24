/**
 * The acts a problem line offers do what they say: each, followed as it is
 * offered, presses the control it was offered for, also when two rows differ
 * only in their spaces or the case of their letters.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A list of rows, each showing its name and a Remove button that writes its id to the line at the top. */
function rowsApp(items: { id: string; name: string }[]): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-rows',
    version: '1.0.0',
    meta: { name: 'Rows', description: 'Rows.' },
    uses: { catalogs: { core: CORE } },
    state: {
      items: { type: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } } } }, initial: items, description: 'Rows.' },
      removed: { type: 'string', initial: 'none', description: 'What was removed last.' },
    },
    actions: { remove: { description: 'Removes.', input: { id: { type: 'string', description: 'Which.' } }, steps: [{ set: 'state.removed', to: '=input.id' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Rows',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`removed ${state.removed}`' } },
                {
                  control: 'core:list',
                  props: { label: 'Things', items: '=state.items', itemKey: 'id' },
                  slots: { item: { control: 'core:stack', children: [{ control: 'core:text', props: { value: '=item.name' } }, { control: 'core:button', props: { label: 'Remove' }, on: { press: { run: 'remove', with: { id: '=item.id' } } } }] } },
                },
              ],
            },
          },
        },
      },
    },
  };
}

async function follow(path: string, act: LookAct): Promise<{ removed: string | undefined; problems: string[] }> {
  const r = await look({ definition: path }, { now: NOW, acts: [act] });
  return { removed: /"removed ([^"]*)"/.exec(r.screens[1]!.text)?.[1], problems: r.screens[1]!.problems };
}

test('rows that differ only in spaces or case: each act a problem line offers presses the row it was offered for', async (t) => {
  for (const [items, given] of [
    [[{ id: 'a', name: 'Milk  ' }, { id: 'b', name: 'Milk' }], { press: 'Remove' }],
    [[{ id: 'a', name: 'Milk' }, { id: 'b', name: ' milk' }, { id: 'c', name: 'Eggs' }], { press: 'Remove' }],
    [[{ id: 'a', name: 'Milk ' }, { id: 'b', name: 'MILK' }, { id: 'c', name: 'Milk' }], { press: 'Remove' }],
  ] as [{ id: string; name: string }[], LookAct][]) {
    const path = writeApp(t, rowsApp(items));
    const r = await look({ definition: path }, { now: NOW, acts: [given] });
    const problem = r.screens[1]!.problems[0]!;
    assert.match(problem, /names \d things .*Say which: /, problem);
    const ready = [...problem.matchAll(/(\{"press":[^}]*\})/g)].map((m) => JSON.parse(m[1]!) as LookAct);
    assert.equal(ready.length, 2, problem);
    assert.deepEqual(await follow(path, ready[0]!), { removed: items[0]!.id, problems: [] }, `${JSON.stringify(ready[0])} in ${problem}`);
    assert.deepEqual(await follow(path, ready[1]!), { removed: items[1]!.id, problems: [] }, `${JSON.stringify(ready[1])} in ${problem}`);
  }
});
