/**
 * A chart's selection in the presenter: pressing a value selects it and
 * pressing it again or Escape clears it, written through a binding or kept
 * by the view when nothing is bound; a chart that neither handles select
 * nor keeps selected offers no selection; the records a selection names are
 * found by itemKey, or else by the category; a selection the chart does not
 * draw now marks nothing and is kept; and the text outline says which value
 * is selected.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderText } from '../src/index.ts';
import type { Json, ViewNode } from '../src/index.ts';
import { code, find, open, state, viewDef } from './helpers.ts';

type Rec = Record<string, unknown>;

const SALES = [
  { id: 'a', q: 'Q1', north: 12, south: 8 },
  { id: 'b', q: 'Q2', north: 15, south: 9 },
  { id: 'c', q: 'Q3', north: 11, south: 14 },
];
const SERIES = [{ field: 'north', label: 'North' }, { field: 'south', label: 'South' }];

function chart(props: Rec, extra: Rec = {}): Rec {
  return { control: 'core:chart', id: 'c', props: { kind: 'bar', label: 'Sales', category: 'q', items: '=state.sales', series: SERIES, ...props }, ...extra };
}

const STATE = {
  sales: { type: 'any', initial: SALES, description: 'The records.' },
  picked: { type: 'core:ChartValue?', initial: null, description: 'The value selected.' },
  last: { type: 'any', initial: null, description: 'The last event.' },
  count: { type: 'integer', initial: 0, description: 'How many events were heard.' },
};

/** Actions that change the app's state as an app does: the selection, and the records. */
const ACTIONS = {
  putPicked: { description: 'Sets the selection.', input: { to: { type: 'any', description: 'The new selection.' } }, steps: [{ set: 'state.picked', to: '=input.to' }] },
  putSales: { description: 'Sets the records.', input: { to: { type: 'any', description: 'The new records.' } }, steps: [{ set: 'state.sales', to: '=input.to' }] },
};

const shown = (n: ViewNode): { items: number[]; series: string } | null => ((n.display as Rec | null)?.['selected'] ?? null) as { items: number[]; series: string } | null;

test('pressing a value selects it, pressing it again clears it, and Escape clears it, through a binding; the payload keeps item and series and adds selected', async () => {
  const { app, session } = await open(viewDef(chart({}, { bind: { selected: 'state.picked' }, on: { select: { set: 'state.last', to: '=event' } } }), { state: STATE }));
  let c = find(session.current(), 'c');
  assert.ok(c.events.includes('select'));
  assert.equal(c.writable['selected'], undefined, 'a painter never writes the selection itself');
  assert.equal(shown(c), null);
  assert.equal(code(await session.event(c.key, 'select', { index: 1, series: 'south' })), 'ok');
  assert.deepEqual(state(app)['picked'], { item: 'Q2', series: 'south' });
  assert.deepEqual(state(app)['last'], { item: SALES[1], series: 'south', selected: { item: 'Q2', series: 'south' } });
  c = find(session.current(), 'c');
  assert.deepEqual(shown(c), { items: [1], series: 'south' });
  assert.match(renderText(session.current()), /chart\) "Sales" bar 3 record\(s\) series "North", "South" selected "Q2", "South" \[on select\]/);
  // The same value again clears it; the event still carries what was pressed.
  assert.equal(code(await session.event(c.key, 'select', { index: 1, series: 'south' })), 'ok');
  assert.equal(state(app)['picked'], null);
  assert.deepEqual(state(app)['last'], { item: SALES[1], series: 'south', selected: null });
  assert.equal(shown(find(session.current(), 'c')), null);
  assert.doesNotMatch(renderText(session.current()), /selected "/);
  // Another series of the same record is another value.
  assert.equal(code(await session.event(c.key, 'select', { index: 1, series: 'north' })), 'ok');
  assert.equal(code(await session.event(c.key, 'select', { index: 1, series: 'south' })), 'ok');
  assert.deepEqual(state(app)['picked'], { item: 'Q2', series: 'south' });
  // Escape names the value whose selection it clears, never null, and selected is null after it.
  assert.equal(code(await session.event(c.key, 'select', { index: null, series: null })), 'ok');
  assert.equal(state(app)['picked'], null);
  assert.deepEqual(state(app)['last'], { item: SALES[1], series: 'south', selected: null });
  assert.equal(code(await session.event(c.key, 'select', { index: 9, series: 'north' })), 'action.invalidInput');
  assert.equal(code(await session.event(c.key, 'select', { index: 0, series: 'west' })), 'action.invalidInput');
  assert.equal(code(await session.input(c.key, 'selected', { item: 'Q1', series: 'north' })), 'action.forbidden');
});

test('an app that sets the selection has it marked; one the chart does not draw now marks nothing, is kept, and is marked again when drawn', async () => {
  const { app, session } = await open(viewDef(chart({}, { bind: { selected: 'state.picked' } }), { state: STATE, actions: ACTIONS }));
  const put = async (action: string, to: unknown): Promise<string> => code(await app.invoke(action, { to }, { surface: null }));
  assert.equal(await put('putPicked', { item: 'Q3', series: 'north' }), 'ok');
  await session.settled();
  assert.deepEqual(shown(find(session.current(), 'c')), { items: [2], series: 'north' });
  // The record filtered away: nothing is marked, nothing is reported, and the app's state is left as it is.
  assert.equal(await put('putSales', SALES.slice(0, 2)), 'ok');
  await session.settled();
  assert.equal(shown(find(session.current(), 'c')), null);
  assert.deepEqual(state(app)['picked'], { item: 'Q3', series: 'north' });
  assert.deepEqual(session.hostDiagnostics().map((d) => d.code), []);
  // Back again, it is marked again.
  assert.equal(await put('putSales', SALES), 'ok');
  await session.settled();
  assert.deepEqual(shown(find(session.current(), 'c')), { items: [2], series: 'north' });
  // Escape while the record is filtered away: nothing is drawn selected, so nothing changes and nothing fails.
  assert.equal(await put('putSales', SALES.slice(0, 2)), 'ok');
  await session.settled();
  assert.equal(code(await session.event(find(session.current(), 'c').key, 'select', { index: null, series: null })), 'ok');
  assert.deepEqual(state(app)['picked'], { item: 'Q3', series: 'north' });
  assert.equal(find(session.current(), 'c').error ?? null, null);
  assert.equal(await put('putSales', SALES), 'ok');
  await session.settled();
  // A series the chart does not draw marks nothing either, and is kept.
  assert.equal(await put('putPicked', { item: 'Q3', series: 'west' }), 'ok');
  await session.settled();
  assert.equal(shown(find(session.current(), 'c')), null);
  assert.deepEqual(state(app)['picked'], { item: 'Q3', series: 'west' });
});

test('itemKey names the records when given; without it the category does, and records that share a category are selected together, with a view diagnostic', async () => {
  const twice = [...SALES, { id: 'd', q: 'Q1', north: 20, south: 2 }];
  const keyed = await open(viewDef(chart({ itemKey: 'id' }, { bind: { selected: 'state.picked' } }), { state: { ...STATE, sales: { type: 'any', initial: twice, description: 'The records.' } } }));
  let c = find(keyed.session.current(), 'c');
  assert.equal(code(await keyed.session.event(c.key, 'select', { index: 3, series: 'north' })), 'ok');
  assert.deepEqual(state(keyed.app)['picked'], { item: 'd', series: 'north' });
  c = find(keyed.session.current(), 'c');
  assert.deepEqual(shown(c), { items: [3], series: 'north' });
  assert.deepEqual(keyed.session.hostDiagnostics().map((d) => d.code), []);

  const plain = await open(viewDef(chart({}, { bind: { selected: 'state.picked' }, on: { select: { set: 'state.last', to: '=event' } } }), { state: { ...STATE, sales: { type: 'any', initial: twice, description: 'The records.' } } }));
  c = find(plain.session.current(), 'c');
  assert.equal(code(await plain.session.event(c.key, 'select', { index: 3, series: 'north' })), 'ok');
  assert.deepEqual(state(plain.app)['picked'], { item: 'Q1', series: 'north' });
  assert.deepEqual(shown(find(plain.session.current(), 'c')), { items: [0, 3], series: 'north' }, 'both records named Q1 are marked');
  const said = plain.session.hostDiagnostics().map((d) => `${d.code}: ${d.message}`);
  assert.ok(said.some((m) => /^view\.key: 1 record\(s\) repeat the "q" of an earlier record; selecting one marks every record of that "q"/.test(m)), said.join('\n'));
  // Pressing the other record of the same category clears it, as it names the same value.
  assert.equal(code(await plain.session.event(c.key, 'select', { index: 0, series: 'north' })), 'ok');
  assert.equal(state(plain.app)['picked'], null);
  // Selected through the second record, Escape names the first one drawn.
  assert.equal(code(await plain.session.event(c.key, 'select', { index: 3, series: 'north' })), 'ok');
  assert.equal(code(await plain.session.event(c.key, 'select', { index: null, series: null })), 'ok');
  assert.deepEqual(state(plain.app)['last'], { item: twice[0], series: 'north', selected: null });
  assert.equal(state(plain.app)['picked'], null);
});

test('an app written for presses, with a handler that reads event.item and no selected, never hears Escape: the host clears its own mark', async () => {
  const words = { type: 'string?', initial: null, description: 'What was picked, in words.' };
  const { app, session } = await open(viewDef(chart({}, { on: { select: [{ set: 'state.words', to: '=`You picked ${event.item.q}.`' }, { set: 'state.count', to: '=state.count + 1' }] } }), { state: { ...STATE, words } }));
  const c = find(session.current(), 'c');
  assert.equal(code(await session.event(c.key, 'select', { index: 2, series: 'north' })), 'ok');
  assert.equal(state(app)['words'], 'You picked Q3.');
  assert.deepEqual(shown(find(session.current(), 'c')), { items: [2], series: 'north' });
  assert.equal(code(await session.event(c.key, 'select', { index: null, series: null })), 'ok');
  assert.equal(state(app)['count'], 1, 'the handler was called once, for the press');
  const after = find(session.current(), 'c');
  assert.equal(after.error ?? null, null, 'no error is shown');
  assert.equal(shown(after), null, 'nothing is drawn as selected');
  assert.equal(after.props['selected'], null);
});

test('the same handler with selected bound hears Escape with the record and series of the value it cleared', async () => {
  const words = { type: 'string?', initial: null, description: 'What was picked, in words.' };
  const { app, session } = await open(viewDef(chart({}, { bind: { selected: 'state.picked' }, on: { select: [{ set: 'state.words', to: '=event.selected == null ? `Cleared ${event.item.q}, ${event.series}.` : `You picked ${event.item.q}.`' }, { set: 'state.last', to: '=event' }] } }), { state: { ...STATE, words } }));
  const c = find(session.current(), 'c');
  assert.equal(code(await session.event(c.key, 'select', { index: 2, series: 'north' })), 'ok');
  assert.equal(code(await session.event(c.key, 'select', { index: null, series: null })), 'ok');
  assert.deepEqual(state(app)['last'], { item: SALES[2], series: 'north', selected: null });
  assert.equal(state(app)['words'], 'Cleared Q3, north.');
  assert.equal(state(app)['picked'], null);
});

test('with a handler and nothing bound, every press is heard as before and the view keeps the selection', async () => {
  const { app, session } = await open(viewDef(chart({}, { on: { select: [{ set: 'state.last', to: '=event' }, { set: 'state.count', to: '=state.count + 1' }] } }), { state: STATE }));
  let c = find(session.current(), 'c');
  for (let i = 0; i < 3; i++) assert.equal(code(await session.event(c.key, 'select', { index: 0, series: 'north' })), 'ok');
  assert.equal(state(app)['count'], 3, 'every press is heard, the second one too');
  assert.deepEqual((state(app)['last'] as Rec)['item'], SALES[0]);
  assert.equal((state(app)['last'] as Rec)['series'], 'north');
  c = find(session.current(), 'c');
  assert.deepEqual(c.props['selected'], { item: 'Q1', series: 'north' }, 'three presses: selected, cleared, selected');
  assert.deepEqual(shown(c), { items: [0], series: 'north' });
});

test('a chart that neither handles select nor keeps selected offers no selection, and is told so', async () => {
  const { session } = await open(viewDef(chart({}), { state: STATE }));
  const c = find(session.current(), 'c');
  assert.ok(!c.events.includes('select'));
  assert.equal((c.display as Rec)['selectable'], false);
  assert.notEqual(code(await session.event(c.key, 'select', { index: 0, series: 'north' })), 'ok');
  assert.equal(find(session.current(), 'c').props['selected'], null, 'nothing is kept');
  // A bound selection alone makes it selectable, as a table's does.
  const bound = await open(viewDef(chart({}, { bind: { selected: 'state.picked' } }), { state: STATE }));
  const b = find(bound.session.current(), 'c');
  assert.ok(b.events.includes('select'));
  assert.equal((b.display as Rec)['selectable'], true);
});

test('a selection given as a value is read through the record key, and one of the wrong shape is left out and reported', async () => {
  const good = await open(viewDef(chart({ selected: { item: 'Q2', series: 'north' } as Json }, { on: { select: { set: 'state.last', to: '=event' } } }), { state: STATE }));
  assert.deepEqual(shown(find(good.session.current(), 'c')), { items: [1], series: 'north' });
  const bad = await open(viewDef(chart({ selected: '=state.last' }, { on: { select: { set: 'state.last', to: '=event' } } }), { state: { ...STATE, last: { type: 'any', initial: 'Q2', description: 'Not a value of a chart.' } } }));
  assert.equal(shown(find(bad.session.current(), 'c')), null);
  assert.ok(bad.session.hostDiagnostics().some((d) => d.code === 'view.prop'));
});
