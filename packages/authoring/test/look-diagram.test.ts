/**
 * A look presses a box of a diagram by its label, as a person presses it on
 * the page: the box is selected, pressing it again clears the selection, and
 * the screen text shows the diagram's boxes and connections.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

function diagramApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.diagram',
    version: '1.0.0',
    meta: { name: 'Diagram', description: 'A diagram whose boxes can be pressed.' },
    uses: { catalogs: { core: CORE } },
    state: { picked: { type: 'string?', initial: null, description: 'The box pressed last.' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Home',
            body: {
              control: 'core:stack',
              children: [
                {
                  control: 'core:diagram',
                  props: {
                    label: 'How an order is placed',
                    boxes: [
                      { id: 'web', label: 'Web shop', detail: 'Next.js' },
                      { id: 'api', label: 'Orders API' },
                      { id: 'db', label: 'Orders', kind: 'store' },
                    ],
                    connections: [{ from: 'web', to: 'api', label: 'REST' }, { from: 'api', to: 'db' }],
                  },
                  bind: { selected: 'state.picked' },
                },
                { control: 'core:text', props: { value: "=state.picked == null ? 'Nothing picked' : `Picked ${state.picked}`" } },
              ],
            },
          },
        },
      },
    },
  };
}

test('a box of a diagram is pressed by its label; pressing it again clears the selection', async (t) => {
  const path = writeApp(t, diagramApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ press: 'Orders API' }, { press: 'orders api' }, { press: 'Web shop' }] });
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], [], []]);
  assert.match(r.screens[0]!.text, /figure \(diagram\) "How an order is placed" 3 box\(es\), 2 connection\(s\)\n/);
  assert.match(r.screens[0]!.text, /\n {4}"Web shop" to "Orders API": "REST"\n/);
  assert.match(r.screens[1]!.text, /selected "Orders API"/);
  assert.match(r.screens[1]!.text, /"Picked api"/);
  assert.match(r.screens[2]!.text, /"Nothing picked"/, 'pressing the selected box again clears it');
  assert.match(r.screens[3]!.text, /"Picked web"/);
});
