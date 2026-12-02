/**
 * A chart's unit, what its axes show, bars on their side and a goal, as the
 * painter draws them: where each is drawn, what assistive technology is
 * told, how the keys move in a horizontal chart, and what the table of the
 * data says. A chart without them draws none of it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Json } from '@openappdefinition/view';
import { CHART_HORIZONTAL_BARS } from '@openappdefinition/view';
import { BASE_CSS } from '../src/index.ts';
import { node, paint, press, settle, view } from './paint-helpers.ts';

const WEEKS: Json = [{ week: 'Week 1', hours: 36, extra: 2 }, { week: 'Week 2', hours: 44, extra: 6 }, { week: 'Week 3', hours: 38, extra: 1 }];

function chartView(props: Record<string, Json>) {
  return view(node('chart', { kind: 'bar', label: 'Hours worked', category: 'week', items: WEEKS, series: [{ field: 'hours', label: 'Hours' }], ...props }, { key: '/c', events: ['select'], handled: ['select'] }));
}

const texts = (root: Element, selector: string): string[] => Array.from(root.querySelectorAll(selector)).map((e) => e.textContent ?? '');
const num = (el: Element | null | undefined, attr: string): number => Number(el?.getAttribute(attr));

test('a chart that uses none of these props draws no axis title, no goal, no description and no note, and its table reads as before', async () => {
  const p = paint(chartView({}), { locale: 'en-US' });
  const fig = p.el('/c');
  assert.equal(fig.querySelectorAll('.oad-c-chart-axis-title, .oad-c-chart-goal').length, 0);
  const plot = fig.querySelector('.oad-c-chart-plot') as HTMLElement;
  assert.equal(plot.getAttribute('aria-describedby'), (fig.querySelector('.oad-c-chart-hint') as HTMLElement).id);
  for (const hidden of fig.querySelectorAll('.oad-c-chart-note, .oad-c-chart-table-caption, p.oad-visually-hidden[id]')) assert.equal((hidden as HTMLElement).hidden, true);
  assert.deepEqual(texts(fig, 'thead th'), ['Category', 'Hours']);
  assert.equal(fig.querySelector('svg')?.getAttribute('height'), '270');
  await p.close();
});

test('a unit is read after each value, said once on the value axis, and in the headings of the table; the ticks stay plain', async () => {
  const p = paint(chartView({ unit: 'hours', categoryLabel: 'Week of the project', valueLabel: 'Hours worked' }), { locale: 'en-US' });
  const fig = p.el('/c');
  const bar = fig.querySelector('.oad-c-bar') as SVGElement;
  assert.equal(bar.getAttribute('aria-label'), 'Week 1, Hours: 36 hours');
  assert.ok(texts(fig, '.oad-c-chart-tick').every((t) => !t.includes('hours')), 'the ticks are plain numbers');
  // The value axis is named above the plot and the category axis under its names, both level, never turned.
  const [valueTitle, categoryTitle] = Array.from(fig.querySelectorAll('.oad-c-chart-axis-title'));
  assert.equal(valueTitle?.textContent, 'Hours worked (hours)');
  assert.equal(categoryTitle?.textContent, 'Week of the project');
  for (const t of [valueTitle, categoryTitle]) assert.equal(t?.getAttribute('transform'), null);
  const firstGrid = fig.querySelector('.oad-c-chart-grid line');
  const lowest = Math.max(...Array.from(fig.querySelectorAll('.oad-c-chart-grid line')).map((l) => num(l, 'y1')));
  assert.ok(num(valueTitle, 'y') < Math.min(num(firstGrid, 'y1'), lowest), 'the value title is above the plot');
  assert.ok(num(categoryTitle, 'y') > Math.max(...Array.from(fig.querySelectorAll('.oad-c-chart-axis .oad-c-chart-tick')).map((t) => num(t, 'y'))), 'the category title is under the names');
  // The plot keeps its size: the titles add rows of their own.
  assert.equal(fig.querySelector('svg')?.getAttribute('height'), String(270 + 18 + 18));
  // The pointer and the keyboard's place read the unit.
  press(p.window, fig.querySelector('.oad-c-chart-plot') as HTMLElement, 'Home');
  assert.equal(fig.querySelector('[aria-live]')?.textContent, 'Week 1, Hours: 36 hours');
  // The table: what the categories are heads the first column, the unit is in the series' heading, the cells are figures.
  assert.deepEqual(texts(fig, 'thead th'), ['Week of the project', 'Hours (hours)']);
  assert.deepEqual(texts(fig, 'tbody td'), ['36', '44', '38']);
  // Assistive technology hears what the axes show with the plot.
  const plot = fig.querySelector('.oad-c-chart-plot') as HTMLElement;
  const [descId] = (plot.getAttribute('aria-describedby') ?? '').split(' ');
  const desc = fig.querySelector(`#${descId}`) as HTMLElement;
  assert.equal(desc.hidden, false);
  assert.equal(desc.textContent, 'Categories: Week of the project. Values: Hours worked, in hours.');
  await p.close();
});

test('a series\' own unit overrides the chart\'s; the axis names a unit only when every series shares it; money and shares are shown without one', async () => {
  const p = paint(chartView({ unit: 'hours', series: [{ field: 'hours', label: 'Hours' }, { field: 'extra', label: 'Distance', unit: 'km' }] }), { locale: 'en-US' });
  let fig = p.el('/c');
  assert.equal(fig.querySelector('[data-series="1"]')?.getAttribute('aria-label'), 'Week 1, Distance: 2 km');
  assert.equal(fig.querySelector('[data-series="0"]')?.getAttribute('aria-label'), 'Week 1, Hours: 36 hours');
  assert.equal(fig.querySelectorAll('.oad-c-chart-axis-title').length, 0, 'two units: none on the axis');
  assert.deepEqual(texts(fig, 'thead th'), ['Category', 'Hours (hours)', 'Distance (km)']);
  p.session.push(chartView({ unit: 'dollars', format: 'currency', currency: 'USD' }));
  await settle();
  fig = p.el('/c');
  assert.equal(fig.querySelector('.oad-c-bar')?.getAttribute('aria-label'), 'Week 1, Hours: $36.00');
  assert.equal(fig.querySelectorAll('.oad-c-chart-axis-title').length, 0);
  p.session.push(chartView({ unit: 'points', series: [{ field: 'hours', label: 'Share', format: 'percent' }] }));
  await settle();
  assert.equal(p.el('/c').querySelector('.oad-c-bar')?.getAttribute('aria-label'), 'Week 1, Share: 3,600%');
  // An empty unit, which the presenter gives a money series it shows plainly, keeps the chart's unit away.
  p.session.push(chartView({ unit: 'dollars', series: [{ field: 'hours', label: 'Spent', format: 'plain', unit: '' }] }));
  await settle();
  assert.equal(p.el('/c').querySelector('.oad-c-bar')?.getAttribute('aria-label'), 'Week 1, Spent: 36');
  await p.close();
});

test('a unit and the axis labels of a pie and a scatter: the pie draws no axis titles but says them, the scatter names its horizontal number', async () => {
  const p = paint(view(node('chart', { kind: 'pie', label: 'Tickets', category: 'team', categoryLabel: 'Team', valueLabel: 'Tickets closed', unit: 'tickets', items: [{ team: 'North', n: 3 }, { team: 'South', n: 1 }], series: [{ field: 'n', label: 'Tickets' }] }, { key: '/c' })), { locale: 'en-US' });
  let fig = p.el('/c');
  assert.equal(fig.querySelectorAll('.oad-c-chart-axis-title').length, 0);
  assert.equal(fig.querySelector('.oad-c-slice')?.getAttribute('aria-label'), 'North: 3 tickets (75%)');
  assert.equal(fig.querySelector('p.oad-visually-hidden[id]')?.textContent, 'Slices: Team. Values: Tickets closed, in tickets.');
  assert.deepEqual(texts(fig, 'thead th'), ['Team', 'Tickets (tickets)']);
  p.session.push(view(node('chart', { kind: 'scatter', label: 'Score', category: 'h', categoryLabel: 'Hours of practice', valueLabel: 'Test score', items: [{ h: 1, s: 50 }, { h: 3, s: 70 }], series: [{ field: 's', label: 'Score' }] }, { key: '/c' })));
  await settle();
  fig = p.el('/c');
  assert.deepEqual(texts(fig, '.oad-c-chart-axis-title'), ['Test score', 'Hours of practice']);
  assert.equal(fig.querySelector('p.oad-visually-hidden[id]')?.textContent, 'Horizontal axis: Hours of practice. Vertical axis: Test score.');
  assert.deepEqual(texts(fig, 'thead th'), ['Hours of practice', 'Score']);
  await p.close();
});

test('horizontal bars: the names down the side, the first at the top, the values along the bottom, the bars growing from the same edge', async () => {
  const p = paint(chartView({ orientation: 'horizontal', unit: 'hours', valueLabel: 'Hours worked', categoryLabel: 'Week' }), { locale: 'en-US' });
  const fig = p.el('/c');
  const bars = Array.from(fig.querySelectorAll('.oad-c-bar'));
  assert.equal(bars.length, 3);
  const ys = bars.map((b) => num(b, 'y'));
  assert.deepEqual([...ys].sort((a, b) => a - b), ys, 'the first category is at the top');
  assert.equal(new Set(bars.map((b) => num(b, 'x'))).size, 1, 'every bar starts at zero');
  const widths = bars.map((b) => num(b, 'width'));
  assert.ok(widths[1]! > widths[2]! && widths[2]! > widths[0]!, 'a bar is as long as its value');
  const names = Array.from(fig.querySelectorAll('.oad-c-chart-name-tick'));
  assert.deepEqual(names.map((n) => n.textContent), ['Week 1', 'Week 2', 'Week 3']);
  for (const [i, n] of names.entries()) {
    assert.equal(n.getAttribute('text-anchor'), 'end');
    assert.ok(num(n, 'x') < num(bars[i], 'x'), 'a name is left of its bar');
  }
  // Values along the bottom, under the bars; the category axis named above the names, the value axis under the values.
  const valueTicks = Array.from(fig.querySelectorAll('.oad-c-chart-grid .oad-c-chart-tick'));
  assert.ok(valueTicks.every((t) => num(t, 'y') > Math.max(...ys)));
  assert.deepEqual(valueTicks.map((t) => t.textContent), ['0', '20', '40', '60']);
  const [category, value] = Array.from(fig.querySelectorAll('.oad-c-chart-axis-title'));
  assert.equal(category?.textContent, 'Week');
  assert.ok(num(category, 'y') < Math.min(...ys));
  assert.equal(value?.textContent, 'Hours worked (hours)');
  assert.ok(num(value, 'y') > Math.max(...valueTicks.map((t) => num(t, 'y'))));
  assert.equal(bars[0]!.getAttribute('aria-label'), 'Week 1, Hours: 36 hours');
  await p.close();
});

test('horizontal bars: up and down move between categories, left and right between the series of one category', async () => {
  const p = paint(chartView({ orientation: 'horizontal', series: [{ field: 'hours', label: 'Hours' }, { field: 'extra', label: 'Extra' }] }), { locale: 'en-US' });
  const fig = p.el('/c');
  const plot = fig.querySelector('.oad-c-chart-plot') as HTMLElement;
  const at = (): string => fig.querySelector(`#${plot.getAttribute('aria-activedescendant')}`)?.getAttribute('aria-label') ?? '';
  press(p.window, plot, 'ArrowDown');
  assert.equal(at(), 'Week 1, Hours: 36');
  press(p.window, plot, 'ArrowDown');
  assert.equal(at(), 'Week 2, Hours: 44');
  press(p.window, plot, 'ArrowRight');
  assert.equal(at(), 'Week 2, Extra: 6');
  press(p.window, plot, 'ArrowDown');
  assert.equal(at(), 'Week 3, Extra: 1');
  press(p.window, plot, 'ArrowUp');
  press(p.window, plot, 'ArrowLeft');
  assert.equal(at(), 'Week 2, Hours: 44');
  press(p.window, plot, 'Enter');
  await settle();
  assert.deepEqual(p.session.requests.map((c) => [c.name, c.payload]), [['select', { index: 1, series: 'hours' }]]);
  // An upright chart keeps its keys: right moves along the categories.
  p.session.push(chartView({ series: [{ field: 'hours', label: 'Hours' }, { field: 'extra', label: 'Extra' }] }));
  await settle();
  press(p.window, plot, 'Home');
  press(p.window, plot, 'ArrowRight');
  assert.equal(at(), 'Week 2, Hours: 44');
  press(p.window, plot, 'ArrowDown');
  assert.equal(at(), 'Week 2, Extra: 6');
  await p.close();
});

test('horizontal bars: a long name wraps to two lines and is cut, with the whole name as its title; too many categories are left out and said', async () => {
  const long = 'Accounts receivable and collections for the northern region and its partners';
  const p = paint(chartView({ orientation: 'horizontal', items: [{ week: long, hours: 3 }, { week: 'IT', hours: 5 }] }), { locale: 'en-US' });
  let fig = p.el('/c');
  const name = fig.querySelector('.oad-c-chart-name-tick') as SVGElement;
  const lines = Array.from(name.querySelectorAll('tspan')).map((t) => t.textContent ?? '');
  assert.equal(lines.length, 2);
  assert.ok(lines[1]!.endsWith('…'));
  assert.ok(long.startsWith(lines[0]!));
  assert.equal(name.querySelector('title')?.textContent, long);
  assert.equal(fig.querySelector('.oad-c-bar')?.getAttribute('aria-label'), `${long}, Hours: 3`);
  assert.equal(texts(fig, '.oad-c-chart-name-tick')[1], 'IT');
  assert.equal(fig.querySelectorAll('.oad-c-chart-name-tick')[1]?.querySelector('title'), null, 'a name shown whole has no title');
  const many: Json = Array.from({ length: CHART_HORIZONTAL_BARS + 10 }, (_, i) => ({ week: `Team ${i + 1}`, hours: 100 - i }));
  p.session.push(chartView({ orientation: 'horizontal', items: many }));
  await settle();
  fig = p.el('/c');
  assert.equal(fig.querySelectorAll('.oad-c-bar').length, CHART_HORIZONTAL_BARS);
  const note = fig.querySelector('.oad-c-chart-note') as HTMLElement;
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, `The first ${CHART_HORIZONTAL_BARS} of ${CHART_HORIZONTAL_BARS + 10} categories are drawn; the table of the data lists them all.`);
  assert.equal(fig.querySelectorAll('tbody tr').length, CHART_HORIZONTAL_BARS + 10);
  // The chart grows with its categories, within its bound.
  const height = Number(fig.querySelector('svg')?.getAttribute('height'));
  assert.ok(height > CHART_HORIZONTAL_BARS * 28 && height < CHART_HORIZONTAL_BARS * 40 + 80, String(height));
  // orientation is for bars only.
  p.session.push(chartView({ kind: 'line', orientation: 'horizontal' }));
  await settle();
  assert.equal(p.el('/c').querySelectorAll('.oad-c-chart-name-tick').length, 0);
  assert.equal(p.el('/c').querySelectorAll('.oad-c-point').length, 3);
  await p.close();
});

test('a goal is a dashed line across the plot at its value, which the axis always reaches, labelled at its trailing end, told and in the table', async () => {
  const p = paint(chartView({ unit: 'hours', goal: { value: 60, label: 'Stretch goal' } }), { locale: 'en-US' });
  let fig = p.el('/c');
  const goal = fig.querySelector('.oad-c-chart-goal') as SVGElement;
  assert.equal(goal.getAttribute('aria-hidden'), 'true');
  const line = goal.querySelector('line') as SVGElement;
  assert.equal(line.getAttribute('y1'), line.getAttribute('y2'));
  const gridYs = Array.from(fig.querySelectorAll('.oad-c-chart-grid line')).map((l) => num(l, 'y1'));
  const tickAt60 = Array.from(fig.querySelectorAll('.oad-c-chart-grid .oad-c-chart-tick')).find((t) => t.textContent === '60');
  assert.ok(tickAt60 !== undefined, 'the axis reaches the goal above every bar');
  assert.equal(num(line, 'y1'), num(tickAt60, 'y'));
  assert.ok(num(line, 'y1') >= Math.min(...gridYs));
  const label = goal.querySelector('text') as SVGElement;
  assert.equal(label.textContent, 'Stretch goal: 60 hours');
  assert.equal(label.getAttribute('text-anchor'), 'end');
  assert.equal(num(label, 'x'), num(line, 'x2'), 'at the trailing end');
  assert.ok(num(label, 'y') < num(line, 'y1'), 'above the line, where no bar reaches');
  assert.ok(num(label, 'y') > 0, 'inside the drawing, clear of the legend and the actions above it');
  // Over bars the dashes lie on a thin band of the surface, so the line reads over a mark of any colour; a label clear of the marks needs no plate.
  const [casing, dashes] = Array.from(goal.querySelectorAll('line'));
  assert.ok(casing?.classList.contains('oad-c-chart-goal-casing') && dashes !== undefined && !dashes.classList.contains('oad-c-chart-goal-casing'));
  assert.deepEqual(['x1', 'x2', 'y1', 'y2'].map((a) => casing?.getAttribute(a)), ['x1', 'x2', 'y1', 'y2'].map((a) => dashes?.getAttribute(a)));
  assert.equal(goal.querySelector('.oad-c-chart-goal-plate'), null);
  assert.match(BASE_CSS, /\.oad-c-chart-goal line\.oad-c-chart-goal-casing \{ stroke: var\(--oad-ui-surface\); stroke-width: 2\.5; stroke-dasharray: none; \}/);
  assert.match(BASE_CSS, /\.oad-c-chart-goal-plate \{ fill: var\(--oad-ui-surface\); \}/);
  assert.equal(fig.querySelector('.oad-c-chart-table-caption')?.textContent, 'Goal, Stretch goal: 60 hours. 0 of 3 are at or above it.');
  assert.equal(fig.querySelector('p.oad-visually-hidden[id]')?.textContent, 'Values in hours. Goal, Stretch goal: 60 hours. 0 of 3 are at or above it.');
  // A goal far above the values still lies on the plot: the axis is stretched to reach it.
  p.session.push(chartView({ goal: { value: 90 } }));
  await settle();
  fig = p.el('/c');
  const top = Math.max(...Array.from(fig.querySelectorAll('.oad-c-chart-grid .oad-c-chart-tick')).map((t) => Number(t.textContent)));
  assert.ok(top >= 90, `the highest tick is ${top}`);
  const far = fig.querySelector('.oad-c-chart-goal line') as SVGElement;
  assert.ok(num(far, 'y1') >= Math.min(...Array.from(fig.querySelectorAll('.oad-c-chart-grid line')).map((l) => num(l, 'y1'))));
  // A goal under every bar is crossed by them: its label stays above the line, outlined in the surface.
  p.session.push(chartView({ goal: { value: 20 } }));
  await settle();
  fig = p.el('/c');
  const crossed = fig.querySelector('.oad-c-chart-goal text') as SVGElement;
  assert.equal(crossed.textContent, 'Goal: 20');
  assert.ok(crossed.classList.contains('oad-c-chart-goal-label--over'));
  // Where it crosses the marks the label stands on a plate of the surface, drawn under it and over the marks, as wide as its words and clear of the line.
  const plate = crossed.previousElementSibling as SVGElement;
  assert.ok(plate.classList.contains('oad-c-chart-goal-plate'));
  assert.ok(num(plate, 'x') + num(plate, 'width') >= num(crossed, 'x') && num(plate, 'width') >= 'Goal: 20'.length * 5);
  assert.ok(num(plate, 'y') + num(plate, 'height') < num(fig.querySelector('.oad-c-chart-goal line') as SVGElement, 'y1'));
  assert.ok(fig.querySelector('.oad-c-chart-marks')?.compareDocumentPosition(plate)! & 4, 'the plate comes after the marks');
  assert.equal(fig.querySelector('.oad-c-chart-table-caption')?.textContent, 'Goal: 20. 3 of 3 are at or above it.');
  // Over lines and points the goal hides nothing of the data: no band and no plate, the dashes alone and the label, outlined in the surface where it crosses them.
  p.session.push(chartView({ kind: 'line', goal: { value: 40 }, items: [{ week: 'Week 1', hours: 50, extra: 30 }, { week: 'Week 2', hours: 52, extra: 28 }], series: [{ field: 'hours', label: 'Hours' }, { field: 'extra', label: 'Extra' }] }));
  await settle();
  fig = p.el('/c');
  assert.ok(fig.querySelector('.oad-c-chart-marks .oad-c-line') !== null);
  assert.equal(fig.querySelectorAll('.oad-c-chart-goal line').length, 1);
  assert.equal(fig.querySelector('.oad-c-chart-goal-casing, .oad-c-chart-goal-plate'), null);
  assert.ok((fig.querySelector('.oad-c-chart-goal text') as SVGElement).classList.contains('oad-c-chart-goal-label--over'));
  // In a stacked chart the goal is compared with the whole stack.
  p.session.push(chartView({ stacked: true, goal: { value: 45 }, series: [{ field: 'hours', label: 'Hours' }, { field: 'extra', label: 'Extra' }] }));
  await settle();
  assert.equal(p.el('/c').querySelector('.oad-c-chart-table-caption')?.textContent, 'Goal: 45. 1 of 3 are at or above it.');
  // Side by side series are not counted.
  p.session.push(chartView({ goal: { value: 45 }, series: [{ field: 'hours', label: 'Hours' }, { field: 'extra', label: 'Extra' }] }));
  await settle();
  assert.equal(p.el('/c').querySelector('.oad-c-chart-table-caption')?.textContent, 'Goal: 45.');
  await p.close();
});

test('a goal on bars on their side runs down the plot with its label above it; a pie or a scatter draws none', async () => {
  const p = paint(chartView({ orientation: 'horizontal', goal: { value: 40, label: 'Target' } }), { locale: 'en-US' });
  const fig = p.el('/c');
  const line = fig.querySelector('.oad-c-chart-goal line') as SVGElement;
  assert.equal(line.getAttribute('x1'), line.getAttribute('x2'));
  const bars = Array.from(fig.querySelectorAll('.oad-c-bar'));
  const label = fig.querySelector('.oad-c-chart-goal text') as SVGElement;
  assert.ok(num(label, 'y') < Math.min(...bars.map((b) => num(b, 'y'))));
  assert.equal(label.textContent, 'Target: 40');
  for (const kind of ['pie', 'scatter']) {
    p.session.push(chartView({ kind, goal: { value: 40, label: 'Target' } }));
    await settle();
    assert.equal(p.el('/c').querySelectorAll('.oad-c-chart-goal').length, 0, kind);
    assert.equal((p.el('/c').querySelector('.oad-c-chart-table-caption') as HTMLElement).hidden, true, kind);
  }
  await p.close();
});

test('text from the app is cleaned and bounded, and drawn as text: a long axis title is cut with its whole as a title', async () => {
  const title = `<b>Requests</b> ${'answered '.repeat(20)}`;
  const p = paint(chartView({ valueLabel: title, unit: 'x'.repeat(60) }), { locale: 'en-US' });
  const fig = p.el('/c');
  assert.equal(fig.querySelectorAll('b').length, 0);
  const shown = fig.querySelector('.oad-c-chart-axis-title') as SVGElement;
  assert.ok((shown.firstChild?.textContent ?? '').endsWith('…'));
  assert.ok((shown.querySelector('title')?.textContent ?? '').startsWith('<b>Requests</b> answered'));
  assert.ok((fig.querySelector('.oad-c-bar')?.getAttribute('aria-label') ?? '').length < 120, 'the unit is bounded');
  await p.close();
});

test('a name in Chinese or Japanese writing is given the room its characters take: bars on their side begin after it, and a longer one wraps and is cut', async () => {
  // Twenty characters, each as wide as the text is high: 11 pixels.
  const name = '北部地域の売掛金と回収および提携先の管理';
  const p = paint(chartView({ orientation: 'horizontal', items: [{ week: name, hours: 3 }, { week: 'IT', hours: 5 }] }), { locale: 'en-US' });
  let tick = p.el('/c').querySelector('.oad-c-chart-name-tick') as SVGElement;
  assert.equal(tick.textContent, name, 'the name is drawn whole, on one line');
  assert.ok(num(tick, 'x') >= [...name].length * 11, `the name ends at ${num(tick, 'x')} and is ${[...name].length * 11} pixels long`);
  const long = name.repeat(3);
  p.session.push(chartView({ orientation: 'horizontal', items: [{ week: long, hours: 3 }, { week: 'IT', hours: 5 }] }));
  await settle();
  tick = p.el('/c').querySelector('.oad-c-chart-name-tick') as SVGElement;
  const lines = Array.from(tick.querySelectorAll('tspan')).map((t) => t.textContent ?? '');
  assert.equal(lines.length, 2);
  assert.ok(lines[1]!.endsWith('…'));
  assert.ok(long.startsWith(lines[0]! + lines[1]!.slice(0, -1)), 'the two lines are the start of the name');
  for (const line of lines) assert.ok(num(tick, 'x') >= [...line].length * 11, `${line} ends at ${num(tick, 'x')} and is ${[...line].length * 11} pixels long`);
  assert.equal(tick.querySelector('title')?.textContent, long);
  await p.close();
});

test('a name is cut between written characters, and a mark written on a letter takes no room', async () => {
  // Two picture characters joined into one: a cut never parts them.
  const pair = String.fromCodePoint(0x1f468, 0x200d, 0x1f469);
  const p = paint(chartView({ orientation: 'horizontal', items: [{ week: `A${pair.repeat(23)}`, hours: 3 }, { week: 'IT', hours: 5 }] }), { locale: 'en-US' });
  const tick = p.el('/c').querySelector('.oad-c-chart-name-tick') as SVGElement;
  const lines = Array.from(tick.querySelectorAll('tspan')).map((t) => t.textContent ?? '');
  assert.equal(lines.length, 2);
  assert.equal((lines[0]!.length - 1) % pair.length, 0, 'the first line ends after a whole picture');
  assert.ok(lines[0]!.length > 1 + pair.length);
  assert.ok(lines[1]!.endsWith('…'));
  assert.equal((lines[1]!.length - 1) % pair.length, 0, 'the second line is cut after a whole picture');
  // Arabic written with its vowel marks: as many characters as the plain name beside it, half of them marks on a letter.
  const voweled = 'اَلْعَرَبِيَّةُ الْفُصْحَى';
  const marks = [...voweled].filter((c) => /\p{M}/u.test(c)).length;
  assert.ok(marks >= 10, 'the name is written with its marks');
  const plain = 'x'.repeat([...voweled].length);
  p.session.push(chartView({ items: [{ week: voweled, hours: 3 }, { week: plain, hours: 5 }, { week: 'IT', hours: 2 }] }));
  await settle();
  const names = texts(p.el('/c'), '.oad-c-chart-axis .oad-c-chart-tick');
  assert.ok(names.some((t) => t.includes(voweled)), `the name written with marks is drawn whole: ${JSON.stringify(names)}`);
  assert.ok(names.some((t) => t.startsWith('xxx') && t.endsWith('…')), `a plain name of as many characters is cut: ${JSON.stringify(names)}`);
  await p.close();
});
