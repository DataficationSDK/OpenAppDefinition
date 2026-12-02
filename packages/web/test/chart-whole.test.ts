/**
 * A chart of whole counts measures them in whole steps: when every value it
 * plots, and its goal, is a whole number, the ticks of its value axis are
 * whole numbers, upright and on its side. A chart with any fractional value
 * keeps the steps it had.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Json } from '@openappdefinition/view';
import { niceDomain, niceStep } from '../src/controls/chart.ts';
import { node, paint, view } from './paint-helpers.ts';

test('the step for whole values is a whole number: never below one, and two and a half becomes five', () => {
  // Without the rule, as before.
  assert.equal(niceStep(1, 4), 0.25);
  assert.equal(niceStep(2, 4), 0.5);
  assert.equal(niceStep(10, 4), 2.5);
  assert.equal(niceStep(100, 4), 25);
  // Whole values.
  assert.equal(niceStep(1, 4, true), 1);
  assert.equal(niceStep(2, 4, true), 1);
  assert.equal(niceStep(3, 4, true), 1);
  assert.equal(niceStep(7, 4, true), 2);
  assert.equal(niceStep(10, 4, true), 5);
  assert.equal(niceStep(12, 4, true), 5);
  assert.equal(niceStep(25, 4, true), 10);
  assert.equal(niceStep(100, 4, true), 25, 'a step of twenty five is whole already');
  assert.equal(niceStep(0, 4, true), 1);
});

test('the domain for whole values runs in whole steps from zero', () => {
  assert.deepEqual(niceDomain(0, 2), { min: 0, max: 2, step: 0.5 });
  assert.deepEqual(niceDomain(0, 1), { min: 0, max: 1, step: 0.25 });
  assert.deepEqual(niceDomain(0, 2, true), { min: 0, max: 2, step: 1 });
  assert.deepEqual(niceDomain(0, 1, true), { min: 0, max: 1, step: 1 });
  assert.deepEqual(niceDomain(0, 3, true), { min: 0, max: 3, step: 1 });
  assert.deepEqual(niceDomain(0, 7, true), { min: 0, max: 8, step: 2 });
  assert.deepEqual(niceDomain(0, 12, true), { min: 0, max: 15, step: 5 });
  assert.deepEqual(niceDomain(0, 25, true), { min: 0, max: 30, step: 10 });
  assert.deepEqual(niceDomain(-3, 2, true), { min: -4, max: 2, step: 2 });
  assert.deepEqual(niceDomain(-1, 2, true), { min: -1, max: 2, step: 1 });
  // All values zero: one step up to one.
  assert.deepEqual(niceDomain(0, 0, true), { min: 0, max: 1, step: 1 });
});

const VISITS = ['Meeting', 'Delivery', 'Interview', 'Maintenance'];

function chartView(counts: number[], props: Record<string, Json> = {}) {
  const items: Json = counts.map((n, i) => ({ reason: VISITS[i % VISITS.length]!, visitors: n }));
  return view(node('chart', { kind: 'bar', label: 'Visitors by reason', category: 'reason', items, series: [{ field: 'visitors', label: 'Visitors' }], ...props }, { key: '/c' }));
}

const valueTicks = (root: Element): string[] => Array.from(root.querySelectorAll('.oad-c-chart-grid .oad-c-chart-tick')).map((t) => t.textContent ?? '');

const CASES: [number[], string[]][] = [
  [[1, 2, 1, 0], ['0', '1', '2']],
  [[1, 3, 0, 2], ['0', '1', '2', '3']],
  [[7, 2, 5, 0], ['0', '2', '4', '6', '8']],
  [[12, 4, 9, 1], ['0', '5', '10', '15']],
  [[25, 3, 17, 8], ['0', '10', '20', '30']],
];

for (const horizontal of [false, true]) {
  test(`${horizontal ? 'bars on their side' : 'upright bars'} of small whole counts have whole ticks`, async () => {
    for (const [counts, ticks] of CASES) {
      const p = paint(chartView(counts, horizontal ? { orientation: 'horizontal' } : {}), { locale: 'en-US' });
      assert.deepEqual(valueTicks(p.el('/c')), ticks, `counts ${counts.join(', ')}`);
      await p.close();
    }
  });
}

test('a whole goal keeps whole ticks; a fractional goal or value keeps the steps as before', async () => {
  let p = paint(chartView([1, 2, 1, 0], { goal: { value: 3, label: 'Expected' } }), { locale: 'en-US' });
  assert.deepEqual(valueTicks(p.el('/c')), ['0', '1', '2', '3']);
  await p.close();
  p = paint(chartView([1, 2, 1, 0], { goal: { value: 1.5, label: 'Expected' } }), { locale: 'en-US' });
  assert.deepEqual(valueTicks(p.el('/c')), ['0', '0.5', '1', '1.5', '2']);
  await p.close();
  for (const horizontal of [false, true]) {
    p = paint(chartView([1, 2, 1.5, 0], horizontal ? { orientation: 'horizontal' } : {}), { locale: 'en-US' });
    assert.deepEqual(valueTicks(p.el('/c')), ['0', '0.5', '1', '1.5', '2'], horizontal ? 'on its side' : 'upright');
    await p.close();
  }
});

test('lines, areas and stacks of whole counts have whole ticks; shares written as percentages keep theirs', async () => {
  for (const kind of ['line', 'area']) {
    const p = paint(chartView([1, 2, 1, 0], { kind }), { locale: 'en-US' });
    assert.deepEqual(valueTicks(p.el('/c')), ['0', '1', '2'], kind);
    await p.close();
  }
  const stacked = view(node('chart', { kind: 'bar', stacked: true, label: 'Visitors', category: 'reason', items: [{ reason: 'Meeting', a: 1, b: 0 }, { reason: 'Delivery', a: 1, b: 1 }], series: [{ field: 'a', label: 'Morning' }, { field: 'b', label: 'Afternoon' }] }, { key: '/c' }));
  let p = paint(stacked, { locale: 'en-US' });
  assert.deepEqual(valueTicks(p.el('/c')), ['0', '1', '2']);
  await p.close();
  p = paint(chartView([1, 0, 1, 0], { format: 'percent' }), { locale: 'en-US' });
  assert.deepEqual(valueTicks(p.el('/c')), ['0%', '25%', '50%', '75%', '100%']);
  await p.close();
});
