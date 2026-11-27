/**
 * The core catalog's `actions` slot and a button that shows its icon alone,
 * as the check sees them: the slot is accepted on the controls that
 * declare it and refused on the others, its node reads the names around its
 * control, and `iconOnly` without an `icon` is reported.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../src/index.ts';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectory } from '../src/node.ts';

const registry = await loadRegistryFromDirectory(CORE_CATALOG_DIRECTORY);

const button = { control: 'core:button', props: { label: 'Export', icon: 'download', iconOnly: true }, on: { press: { set: 'state.count', to: '=state.count + 1' } } };

function app(body: unknown): unknown {
  return {
    oad: '0.2',
    id: 'com.example.actions',
    version: '1.0.0',
    meta: { name: 'Actions', description: 'Controls with actions.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state: { count: { type: 'integer', initial: 0, description: 'Presses.' }, rows: { type: 'any[]', initial: [], description: 'Rows.' } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', state: { open: { type: 'boolean', initial: false, description: 'Open.' } }, body } } } },
  };
}

const items = '=state.rows';
const WITH_ACTIONS: Record<string, Record<string, unknown>> = {
  group: { control: 'core:group', props: { title: 'Figures' }, children: [] },
  chart: { control: 'core:chart', props: { kind: 'bar', label: 'Sales', items, category: 'month', series: [{ field: 'sales', label: 'Sales' }] } },
  table: { control: 'core:table', props: { label: 'Rows', items, columns: [{ field: 'name', label: 'Name' }] } },
  list: { control: 'core:list', props: { label: 'Rows', items }, slots: { item: { control: 'core:text', props: { value: '=item.name' } } } },
  canvas: { control: 'core:canvas', props: { label: 'Board', scene: [] } },
  diagram: { control: 'core:diagram', props: { label: 'Parts', boxes: [{ id: 'a', label: 'A' }] } },
  alert: { control: 'core:alert', props: { title: 'Saved', tone: 'success' } },
};

function withActions(node: Record<string, unknown>, actions: unknown): Record<string, unknown> {
  return { ...node, slots: { ...((node['slots'] as Record<string, unknown> | undefined) ?? {}), actions } };
}

test('the controls with a header of their own, and the alert, take an actions slot that the check accepts', () => {
  for (const [name, node] of Object.entries(WITH_ACTIONS)) {
    const result = check(app(withActions(node, button)), registry);
    assert.deepEqual(result.diagnostics.map((d) => `${d.code} ${d.pointer}`), [], name);
  }
});

test('a control without the slot refuses it with slot.unknown', () => {
  const others = [
    { control: 'core:stat', props: { label: 'Open', value: 3 } },
    { control: 'core:stack', children: [] },
    { control: 'core:form', children: [] },
    { control: 'core:tabs', children: [] },
    { control: 'core:button', props: { label: 'Go' } },
  ];
  for (const node of others) {
    const codes = check(app(withActions(node, button)), registry).diagnostics.map((d) => `${d.code} ${d.pointer}`);
    assert.deepEqual(codes, ['slot.unknown /surfaces/visual/views/home/body/slots/actions'], node.control);
  }
});

test('the node in the slot reads what a child at its place reads: state, view state and the names of an each around its control', () => {
  const stack = {
    control: 'core:stack',
    children: [
      {
        ...WITH_ACTIONS['chart'],
        each: { in: '[1, 2]', as: 'n', key: 'n' },
        slots: {
          actions: {
            control: 'core:stack',
            props: { direction: 'horizontal' },
            children: [
              { control: 'core:button', props: { label: '=`Export ${n}`', icon: 'download', iconOnly: '=view.open' }, on: { press: { set: 'state.count', to: '=state.count + n' } } },
              { control: 'core:text', props: { value: '=`${state.count}`' } },
            ],
          },
        },
      },
    ],
  };
  assert.deepEqual(check(app(stack), registry).diagnostics, []);
  // A name that is not around the control is not visible in its slot.
  const unknown = withActions(WITH_ACTIONS['chart']!, { control: 'core:text', props: { value: '=`${item.name}`' } });
  assert.ok(check(app(unknown), registry).diagnostics.some((d) => d.code === 'reference.unknown' || d.code.startsWith('expression.')));
});

test('a button that is to show only its icon but has none is reported, with a warning at iconOnly', () => {
  const r = check(app({ control: 'core:button', props: { label: 'Export', iconOnly: true } }), registry);
  assert.deepEqual(r.diagnostics.map((d) => `${d.severity} ${d.code} ${d.pointer}`), ['warning prop.iconOnlyWithoutIcon /surfaces/visual/views/home/body/props/iconOnly']);
  assert.match(r.diagnostics[0]!.message, /label is shown instead/);
  // With an icon, an icon bound or computed, or iconOnly false or computed, nothing is said.
  for (const props of [{ label: 'Export', icon: 'download', iconOnly: true }, { label: 'Export', icon: '=view.open ? "add" : "remove"', iconOnly: true }, { label: 'Export', iconOnly: false }, { label: 'Export', iconOnly: '=view.open' }]) {
    assert.deepEqual(check(app({ control: 'core:button', props }), registry).diagnostics, [], JSON.stringify(props));
  }
});
