/**
 * A chart's unit, what its axes show, bars on their side and a goal, as the
 * presenter resolves them: each reaches the painter as given; a value of the
 * wrong kind is left out with a view diagnostic, as any prop's is; a prop a
 * kind has no use for is ignored and reported; a unit beside money or shares
 * is reported; a long horizontal chart is reported; and the text outline
 * names them all on the chart's line.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { find, open, viewDef } from './helpers.ts';
import { CHART_HORIZONTAL_BARS, renderText } from '../src/index.ts';
import type { Json } from '../src/index.ts';

const ITEMS = [{ m: 'Jan', v: 36, w: 4 }, { m: 'Feb', v: 41, w: 6 }];

/** A chart whose props are read from state, so that values the check would refuse still reach the presenter. */
async function chartOf(props: Record<string, unknown>, config: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = {};
  const bound: Record<string, unknown> = {};
  for (const [k, v] of Object.entries({ items: ITEMS, series: [{ field: 'v', label: 'Hours' }], ...props })) {
    if (['kind', 'label', 'category'].includes(k)) bound[k] = v;
    else {
      state[k] = { type: 'any', initial: v };
      bound[k] = `=state.${k}`;
    }
  }
  const d = viewDef({ control: 'core:chart', id: 'c', props: { kind: 'bar', label: 'Hours', category: 'm', ...bound } }, { state });
  const { session } = await open(d, {}, config);
  const c = find(session.current(), 'c');
  return { c, diagnostics: session.hostDiagnostics(), text: renderText(session.current()) };
}

test('a unit, what the axes show, horizontal bars and a goal reach the painter as given, with nothing reported', async () => {
  const { c, diagnostics } = await chartOf({ unit: 'hours', categoryLabel: 'Month', valueLabel: 'Hours worked', orientation: 'horizontal', goal: { value: 40, label: 'Weekly target' }, series: [{ field: 'v', label: 'Hours' }, { field: 'w', label: 'Overtime', unit: 'h' }] });
  assert.equal(c.props['unit'], 'hours');
  assert.equal(c.props['categoryLabel'], 'Month');
  assert.equal(c.props['valueLabel'], 'Hours worked');
  assert.equal(c.props['orientation'], 'horizontal');
  assert.deepEqual(c.props['goal'], { value: 40, label: 'Weekly target' });
  assert.equal((c.props['series'] as Record<string, Json>[])[1]!['unit'], 'h');
  assert.deepEqual(diagnostics.map((x) => x.code), []);
});

test('a new prop with a value of the wrong kind is left out, or takes its default, and is reported, as any prop is', async () => {
  const bad: [string, unknown][] = [
    ['unit', 5],
    ['unit', ''],
    ['unit', 'u'.repeat(25)],
    ['categoryLabel', ''],
    ['valueLabel', 'v'.repeat(81)],
    ['orientation', 'diagonal'],
    ['goal', 40],
    ['goal', { label: 'Target' }],
    ['goal', { value: '40' }],
    ['goal', { value: 40, label: '' }],
    ['goal', { value: 40, colour: 'red' }],
  ];
  for (const [prop, value] of bad) {
    const { c, diagnostics } = await chartOf({ [prop]: value });
    // A prop with a default takes it instead, as any prop does.
    assert.equal(c.props[prop], prop === 'orientation' ? 'vertical' : undefined, `${prop} ${JSON.stringify(value)} is left out`);
    assert.ok(diagnostics.some((x) => x.code === 'view.prop' && x.message.includes(`"${prop}"`) && x.message.includes('wrong type')), `${prop} ${JSON.stringify(value)} is reported`);
  }
  // A series' unit is checked with the series, which is left out whole, as a series with a bad format is.
  const series = await chartOf({ series: [{ field: 'v', label: 'Hours', unit: '' }] });
  assert.ok(series.diagnostics.some((x) => x.code === 'view.prop' && x.message.includes('"series"')));
});

test('orientation is ignored with a kind other than bar, and a goal with pie or scatter, each with a view diagnostic', async () => {
  for (const kind of ['line', 'area', 'pie', 'scatter']) {
    const { c, diagnostics } = await chartOf({ kind, orientation: 'horizontal' });
    assert.equal(c.props['orientation'], undefined, `${kind}: orientation is removed`);
    assert.ok(diagnostics.some((x) => x.code === 'view.prop' && x.message === 'orientation applies to a bar chart only; it is ignored' && x.detail === `kind: ${kind}`), kind);
  }
  const bar = await chartOf({ kind: 'bar', orientation: 'horizontal' });
  assert.equal(bar.c.props['orientation'], 'horizontal');
  for (const kind of ['pie', 'scatter']) {
    const { c, diagnostics } = await chartOf({ kind, goal: { value: 3 } });
    assert.equal(c.props['goal'], undefined, `${kind}: the goal is removed`);
    assert.ok(diagnostics.some((x) => x.code === 'view.prop' && x.message === 'a goal applies to a bar, line or area chart only; it is ignored'), kind);
  }
  for (const kind of ['bar', 'line', 'area']) {
    const { c, diagnostics } = await chartOf({ kind, goal: { value: 3 } });
    assert.deepEqual(c.props['goal'], { value: 3 }, kind);
    assert.deepEqual(diagnostics, [], kind);
  }
});

test('a unit beside money or shares is reported and the format wins; without a currency the money series is shown plainly and still without the unit', async () => {
  const money = await chartOf({ unit: 'dollars', format: 'currency', currency: 'USD' });
  assert.ok(money.diagnostics.some((x) => x.code === 'view.prop' && x.message === 'a unit is shown with plain numbers only; values formatted as currency or percent are shown without it' && x.detail === 'series: v'));
  const share = await chartOf({ series: [{ field: 'v', label: 'Share', format: 'percent', unit: 'points' }] });
  assert.ok(share.diagnostics.some((x) => x.message.startsWith('a unit is shown with plain numbers only')));
  const plain = await chartOf({ unit: 'hours', format: 'plain' });
  assert.deepEqual(plain.diagnostics, []);
  // No currency is known for this person: the series becomes plain, and an empty unit keeps the chart's from it.
  const unknown = await chartOf({ unit: 'dollars', series: [{ field: 'v', label: 'Spent', format: 'currency' }] });
  const s = (unknown.c.props['series'] as Record<string, Json>[])[0]!;
  assert.equal(s['format'], 'plain');
  assert.equal(s['unit'], '');
  const known = await chartOf({ unit: 'dollars', series: [{ field: 'v', label: 'Spent', format: 'currency' }] }, { env: { currency: 'EUR' } });
  assert.equal((known.c.props['series'] as Record<string, Json>[])[0]!['unit'], undefined);
});

test(`a horizontal bar chart of more than ${CHART_HORIZONTAL_BARS} categories is reported; the painter still receives every record for its table`, async () => {
  const many = Array.from({ length: CHART_HORIZONTAL_BARS + 5 }, (_, i) => ({ m: `T${i}`, v: i }));
  const over = await chartOf({ items: many, orientation: 'horizontal' });
  assert.ok(over.diagnostics.some((x) => x.code === 'view.limit' && x.message === `the horizontal bar chart has ${CHART_HORIZONTAL_BARS + 5} categories; the first ${CHART_HORIZONTAL_BARS} are drawn, and the table of its data holds them all`));
  assert.equal((over.c.props['items'] as Json[]).length, CHART_HORIZONTAL_BARS + 5);
  const at = await chartOf({ items: many.slice(0, CHART_HORIZONTAL_BARS), orientation: 'horizontal' });
  assert.deepEqual(at.diagnostics, []);
  const upright = await chartOf({ items: many });
  assert.deepEqual(upright.diagnostics, []);
});

test('the outline names the orientation when horizontal, the units, what the axes show and the goal on the chart\'s line', async () => {
  const { text } = await chartOf({ unit: 'hours', categoryLabel: 'Month', valueLabel: 'Hours worked', orientation: 'horizontal', goal: { value: 40, label: 'Weekly target' }, series: [{ field: 'v', label: 'Hours' }, { field: 'w', label: 'Overtime', unit: 'h' }] });
  assert.match(text, /^- figure \(chart\) "Hours" bar horizontal 2 record\(s\) series "Hours", "Overtime" \(unit "h"\) unit "hours" category axis "Month" value axis "Hours worked" goal 40 "Weekly target"$/m);
  // Records are printed as stored: the unit is said once, on the chart's line.
  assert.match(text, /^ {2}record "Jan": "Hours" 36, "Overtime" 4$/m);
  const unnamed = await chartOf({ goal: { value: 39 } });
  assert.match(unnamed.text, /^- figure \(chart\) "Hours" bar 2 record\(s\) series "Hours" goal 39$/m);
  // A unit beside money is not said, as it is not shown; a unit no drawn series uses is not said either.
  const money = await chartOf({ unit: 'dollars', format: 'currency', currency: 'USD' });
  assert.match(money.text, /^- figure \(chart\) "Hours" bar 2 record\(s\) series "Hours" \(currency USD\)$/m);
  const own = await chartOf({ unit: 'hours', series: [{ field: 'v', label: 'Distance', unit: 'km' }] });
  assert.match(own.text, /^- figure \(chart\) "Hours" bar 2 record\(s\) series "Distance" \(unit "km"\)$/m);
  // An ignored prop is not printed: the outline says what the page draws.
  const line = await chartOf({ kind: 'line', orientation: 'horizontal' });
  assert.match(line.text, /^- figure \(chart\) "Hours" line 2 record\(s\) series "Hours"$/m);
  const pie = await chartOf({ kind: 'pie', goal: { value: 3 }, categoryLabel: 'Month' });
  assert.match(pie.text, /^- figure \(chart\) "Hours" pie 2 record\(s\) series "Hours" category axis "Month"$/m);
});
