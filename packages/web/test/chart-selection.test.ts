/**
 * A chart's selection as the painter draws and says it: the selected value
 * keeps a solid outline over its mark and its words say it is selected, in
 * the plot, the tip, the live region and the table of the data; the place
 * of the keys is a ring of its own, drawn only while the keyboard is in the
 * plot; a press sends the value pressed and Escape clears the selection; a
 * press of empty space sends nothing; and a chart that offers no selection
 * leaves no mark after a press.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Json } from '@openappdefinition/view';
import { BASE_CSS } from '../src/index.ts';
import { node, paint, press, settle, view } from './paint-helpers.ts';

const ITEMS: Json = [{ q: 'Q1', north: 12, south: 8 }, { q: 'Q2', north: 15, south: 9 }, { q: 'Q3', north: 11, south: 14 }];
const SERIES: Json = [{ field: 'north', label: 'North' }, { field: 'south', label: 'South' }];

/** A chart as the presenter hands it over: selectable, with the records it selects by position. */
function chartView(props: Record<string, Json>, selected: { items: number[]; series: string } | null, selectable = true) {
  return view(node('chart', { kind: 'bar', label: 'Sales', category: 'q', items: ITEMS, series: SERIES, ...props }, { key: '/c', events: selectable ? ['select'] : [], handled: selectable ? ['select'] : [], display: { selectable, selected } as Json }));
}

const rings = (fig: Element, which: 'selected' | 'keys'): Element[] => Array.from(fig.querySelectorAll(`.oad-c-chart-rings .oad-c-ring--${which}`));
const label = (fig: Element, i: number, s: number): string => fig.querySelector(`[data-index="${i}"][data-series="${s}"]`)?.getAttribute('aria-label') ?? '';

const KINDS: [string, Record<string, Json>][] = [
  ['bar', {}],
  ['stacked bar', { stacked: true }],
  ['horizontal bar', { orientation: 'horizontal' }],
  ['line', { kind: 'line' }],
  ['area', { kind: 'area', stacked: true }],
  ['pie', { kind: 'pie' }],
  ['scatter', { kind: 'scatter', category: 'north', series: [{ field: 'south', label: 'South' }] }],
];

test('every kind outlines the selected value and rings the place of the keys apart from it, the ring only while the keyboard is in the plot', async () => {
  for (const [name, props] of KINDS) {
    const series = name === 'pie' || name === 'scatter' ? 0 : 1;
    const field = name === 'pie' ? 'north' : 'south';
    const p = paint(chartView(props, { items: [2], series: field }), { locale: 'en-US' });
    const fig = p.el('/c');
    const plot = fig.querySelector('.oad-c-chart-plot') as HTMLElement;
    const sel = rings(fig, 'selected');
    assert.equal(sel.length, 1, `${name}: one outline`);
    assert.equal(rings(fig, 'keys').length, 0, `${name}: no ring of the keys before the keyboard is in the plot`);
    const mark = fig.querySelector(`[data-index="2"][data-series="${series}"]`) as Element;
    assert.equal(mark.hasAttribute('data-selected'), true, name);
    assert.match(mark.getAttribute('aria-label') ?? '', /, selected$/, name);
    assert.match(mark.querySelector('title')?.textContent ?? '', /, selected$/, name);
    // The outline is drawn over the selected mark's own shape: the same place, never over another mark.
    if (sel[0]!.localName === 'rect') assert.equal(sel[0]!.getAttribute('x'), mark.getAttribute('x'), name);
    if (sel[0]!.localName === 'path') assert.equal(sel[0]!.getAttribute('d'), mark.getAttribute('d'), name);
    // The keys move elsewhere: both marks are there, and they differ.
    press(p.window, plot, 'Home');
    const keys = rings(fig, 'keys');
    assert.equal(keys.length, 1, `${name}: the keys are ringed`);
    assert.equal(rings(fig, 'selected').length, 1, `${name}: the outline stays`);
    assert.notEqual(plot.getAttribute('aria-activedescendant'), mark.id, `${name}: the keys are on another value`);
    assert.doesNotMatch(label(fig, 0, 0), /selected/, `${name}: the value of the keys is not called selected`);
    // A press with a pointer takes the ring of the keys away; the outline stays.
    plot.dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }) as unknown as Event);
    assert.equal(rings(fig, 'keys').length, 0, `${name}: nothing of the keys is left after a press`);
    assert.equal(rings(fig, 'selected').length, 1, name);
    await p.close();
  }
  // The two look different: a solid outline in the colour of the text, and a dashed ring in the focus colour.
  assert.match(BASE_CSS, /\.oad-c-ring--selected \{ stroke: var\(--oad-ui-text\); stroke-width: 2\.5;/);
  assert.match(BASE_CSS, /\.oad-c-ring--keys \{ stroke: var\(--oad-ui-focus\); stroke-width: 2; stroke-dasharray: 4 3; \}/);
  assert.match(BASE_CSS, /@media \(forced-colors: active\) \{[^@]*\.oad-c-ring--selected \{ forced-color-adjust: none; stroke: Highlight;/);
});

test('the table of the data marks the selected value and says so; the live region says a change of the selection', async () => {
  const p = paint(chartView({}, null), { locale: 'en-US' });
  const fig = p.el('/c');
  const live = fig.querySelector('[aria-live]') as HTMLElement;
  assert.equal(fig.querySelectorAll('td[data-selected]').length, 0);
  p.session.push(chartView({}, { items: [1], series: 'south' }));
  await settle();
  const cell = fig.querySelectorAll('details tbody tr')[1]!.querySelectorAll('td')[1]!;
  assert.equal(cell.hasAttribute('data-selected'), true);
  assert.equal(cell.textContent, '9, selected');
  assert.equal(fig.querySelectorAll('td[data-selected]').length, 1);
  assert.equal(live.textContent, 'Q2, South: 9, selected');
  // The app clears it.
  p.session.push(chartView({}, null));
  await settle();
  assert.equal(live.textContent, 'Selection cleared.');
  assert.equal(rings(fig, 'selected').length, 0);
  assert.equal(fig.querySelectorAll('td[data-selected]').length, 0);
  assert.doesNotMatch(fig.querySelector('svg')?.innerHTML ?? '', /selected/);
  await p.close();
});

test('a press sends the value pressed, Enter the value of the keys, Escape a clearing only while a value is selected, and empty space nothing', async () => {
  const p = paint(chartView({}, null), { locale: 'en-US' });
  const fig = p.el('/c');
  const plot = fig.querySelector('.oad-c-chart-plot') as HTMLElement;
  press(p.window, plot, 'Escape');
  plot.querySelector('svg')!.dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }) as unknown as Event);
  await settle();
  assert.equal(p.session.requests.length, 0, 'Escape with nothing selected and a press of empty space send nothing');
  fig.querySelector('[data-index="1"][data-series="1"]')!.dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }) as unknown as Event);
  await settle();
  p.session.push(chartView({}, { items: [1], series: 'south' }));
  await settle();
  // The selected mark is pressed again: the same value is sent, and the presenter works out that it clears.
  fig.querySelector('[data-index="1"][data-series="1"]')!.dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }) as unknown as Event);
  press(p.window, plot, 'Home');
  press(p.window, plot, 'Enter');
  press(p.window, plot, 'Escape');
  await settle();
  assert.deepEqual(p.session.requests.map((r) => r.payload), [{ index: 1, series: 'south' }, { index: 1, series: 'south' }, { index: 0, series: 'north' }, { index: null, series: null }]);
  assert.equal((fig.querySelector('.oad-c-chart-hint') as HTMLElement).textContent, 'Use the arrow keys to move between values, Enter to select one and Escape to clear the selection.');
  await p.close();
});

test('a chart that offers no selection leaves no mark after a press, only its tip', async () => {
  const p = paint(chartView({}, null, false), { locale: 'en-US' });
  const fig = p.el('/c');
  const plot = fig.querySelector('.oad-c-chart-plot') as HTMLElement;
  plot.dispatchEvent(new p.window.Event('pointerdown', { bubbles: true }) as unknown as Event);
  fig.querySelector('[data-index="1"][data-series="1"]')!.dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }) as unknown as Event);
  press(p.window, plot, 'Escape');
  await settle();
  assert.equal(p.session.requests.length, 0);
  assert.equal(fig.querySelectorAll('.oad-c-ring').length, 0, 'nothing is outlined or ringed');
  assert.equal(fig.querySelectorAll('[data-selected]').length, 0);
  assert.equal((fig.querySelector('.oad-c-chart-tip') as HTMLElement).textContent, 'Q2, South: 9');
  assert.equal((fig.querySelector('[aria-live]') as HTMLElement).textContent, 'Q2, South: 9');
  await p.close();
});
