/**
 * A slot with no names of its own, such as the `actions` of a chart, a
 * table or an alert, is filled once by the presenter for every control that
 * declares one: its node reads the names around its control, its handlers
 * run, and the text outline names it on a line of its own under its control.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLOT_ONCE, filledOnce, renderText } from '../src/index.ts';
import type { ViewNode } from '../src/index.ts';
import { find, findAll, open, state, viewDef } from './helpers.ts';

const press = { press: { set: 'state.count', to: '=state.count + n' } };
const chart = (actions: unknown): Record<string, unknown> => ({
  control: 'core:chart',
  each: { in: '[1, 2]', as: 'n', key: 'n' },
  props: { kind: 'bar', label: '=`Sales ${n}`', items: [{ m: 'Jan', v: 3 }], category: 'm', series: [{ field: 'v', label: 'Value' }] },
  slots: { actions },
});
const exportRow = {
  control: 'core:stack',
  props: { direction: 'horizontal' },
  children: [
    { control: 'core:button', props: { label: '=`Export ${n}`', icon: 'download', iconOnly: true }, on: press },
    { control: 'core:text', props: { value: '=`${state.count} of ${view.limit}`' } },
  ],
};
const STATE = { count: { type: 'integer', initial: 0, description: 'Presses.' } };
const VIEW_STATE = { limit: { type: 'integer', initial: 9, description: 'A view value.' } };

function viewWith(body: unknown): ReturnType<typeof viewDef> {
  const d = viewDef(body, { state: STATE }) as unknown as { surfaces: { visual: { views: { home: Record<string, unknown> } } } };
  d.surfaces.visual.views.home['state'] = VIEW_STATE;
  return d as unknown as ReturnType<typeof viewDef>;
}

test('a slot is filled once exactly when its contract declares no names of its own', () => {
  assert.equal(filledOnce({ description: 'Actions.' }), true);
  assert.equal(filledOnce({ description: 'Actions.', scope: {} }), true);
  assert.equal(filledOnce({ description: 'Rows.', scope: { item: 'any' } }), false);
  assert.equal(filledOnce(undefined), false);
});

test('the actions slot is resolved once per control, reads the names of an each, state and view state around it, and its press runs its handler', async () => {
  const { app, session } = await open(viewWith({ control: 'core:stack', children: [chart(exportRow)] }));
  const surface = session.current();
  const charts = findAll(surface, (n) => n.control === 'org.openappdefinition.core:chart');
  assert.equal(charts.length, 2);
  for (const [i, c] of charts.entries()) {
    const instances = c.slots['actions'] ?? [];
    assert.equal(instances.length, 1, 'one instance');
    assert.equal(instances[0]!.id, SLOT_ONCE);
    const row = instances[0]!.nodes[0] as ViewNode;
    assert.equal(row.key, `${c.key}/slots/actions[${SLOT_ONCE}]`);
    const [button, text] = row.children as [ViewNode, ViewNode];
    assert.equal(button.accessibility.label, `Export ${i + 1}`);
    assert.equal(button.props['iconOnly'], true);
    assert.deepEqual(button.handled, ['press']);
    assert.equal(text.props['value'], '0 of 9');
  }
  assert.ok(!surface.diagnostics.some((d) => d.code === 'view.slot'), JSON.stringify(surface.diagnostics));
  // The second chart's button adds its own n.
  const second = find(surface, 'Export 2');
  const r = await session.event(second.key, 'press', {});
  assert.equal(r.ok, true, JSON.stringify(r));
  await session.settled();
  assert.equal(state(app)['count'], 2);
  assert.equal(find(session.current(), (n) => n.control === 'org.openappdefinition.core:text' && n.key.startsWith(charts[0]!.key)).props['value'], '2 of 9');
});

test('a control with no model of its own (a group, an alert) gets its actions too, and a hidden control keeps them out of the tree', async () => {
  const button = (): unknown => ({ control: 'core:button', props: { label: 'Retry' }, on: { press: { set: 'state.count', to: '=state.count + 1' } } });
  const { session } = await open(
    viewDef(
      {
        control: 'core:stack',
        children: [
          { control: 'core:group', props: { title: 'Figures' }, slots: { actions: button() }, children: [] },
          { control: 'core:alert', props: { title: 'Saved', tone: 'success' }, slots: { actions: button() } },
          { control: 'core:alert', props: { title: 'Hidden', hidden: true }, slots: { actions: button() } },
        ],
      },
      { state: STATE },
    ),
  );
  const surface = session.current();
  for (const label of ['Figures', 'Saved']) {
    const n = find(surface, label);
    assert.equal(n.slots['actions']?.length, 1, label);
    assert.equal(n.slots['actions']![0]!.nodes[0]!.accessibility.label, 'Retry');
  }
  assert.deepEqual(find(surface, 'Hidden').slots, {});
  assert.deepEqual(surface.diagnostics, []);
});

test('the text outline names the actions on a line of their own right under the control, before its content', async () => {
  const { session } = await open(viewWith({ control: 'core:stack', children: [chart(exportRow)] }));
  const lines = renderText(session.current()).split('\n');
  const at = lines.findIndex((l) => l.includes('(chart) "Sales 1"'));
  assert.ok(at >= 0, lines.join('\n'));
  assert.equal(lines[at + 1], `    actions: button (button) "Export 1" icon download icon only [on press]; paragraph (text) "0 of 9"`);
  assert.match(lines[at + 2]!, /^ {4}record "Jan"/);
  // A table: the actions come before the columns and rows; a node larger than a row is written below the name.
  const table = {
    control: 'core:table',
    props: { label: 'Rows', items: [{ id: 'a', name: 'A' }], columns: [{ field: 'name', label: 'Name' }] },
    slots: { actions: { control: 'core:group', props: { title: 'More' }, children: [{ control: 'core:button', props: { label: 'Add' }, on: { press: { set: 'state.count', to: 1 } } }] } },
  };
  const t = await open(viewDef(table, { state: STATE }));
  const text = renderText(t.session.current()).split('\n');
  const ti = text.findIndex((l) => l.includes('(table) "Rows"'));
  assert.deepEqual(text.slice(ti + 1, ti + 5), ['  actions:', '    - group (group) "More"', '      - button (button) "Add" [on press]', '  columns: "Name"']);
});
