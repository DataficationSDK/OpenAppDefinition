/**
 * Small details of drawing, each against hand-built nodes: the start of a
 * plain number's box, a badge in a row, a progress in percent, a group that
 * is a tab's panel, a toggle's hint, repeated siblings in a row, a grid of
 * five or six columns, and hit testing a scene as an app wrote it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_CSS, hitTest, shapesOf } from '../src/index.ts';
import { node, paint, settle, view } from './paint-helpers.ts';
import type { Painted } from './paint-helpers.ts';

/** The style the browser window computes for an element of the painted page. */
function styleOf(p: Painted, el: Element | null): CSSStyleDeclaration {
  return (p.window as unknown as Window).getComputedStyle(el as Element);
}

test('numberInput: a plain number starts where the text of every other input starts; an amount after a symbol sits close to it', async () => {
  const p = paint(view(node('stack', {}, { key: '/s', children: [
    node('textInput', { label: 'Name', value: 'Ada' }, { key: '/t' }),
    node('numberInput', { label: 'Quantity', value: 2 }, { key: '/n' }),
    node('numberInput', { label: 'Price', value: 4.5, format: 'currency', currency: 'USD' }, { key: '/c' }),
  ] })));
  await settle();
  const start = (key: string): string => styleOf(p, p.el(key).querySelector('input')).paddingInlineStart;
  assert.equal(start('/n'), start('/t'), 'nothing moves the text of a plain number');
  assert.equal(start('/c'), '4px', 'after a currency symbol the amount follows it closely');
  await p.close();
});

test('badge: in a row it lines up as the row says, and in a column it keeps its own width at the start', async () => {
  const p = paint(view(node('stack', {}, { key: '/s', children: [
    node('stack', { direction: 'horizontal', align: 'center' }, { key: '/row', children: [node('button', { label: 'Approve' }, { key: '/b' }), node('badge', { label: 'Waiting' }, { key: '/row-badge' })] }),
    node('badge', { label: 'New' }, { key: '/col-badge' }),
  ] })));
  await settle();
  const align = (key: string): string => styleOf(p, p.el(key)).alignSelf;
  assert.equal(align('/row-badge'), 'auto', 'a badge in a row follows the row\'s alignment, centered here');
  assert.equal(align('/col-badge'), 'flex-start');
  await p.close();
});

test('progress: with a percent format the words are the share alone, drawn and announced', async () => {
  const p = paint(view(node('stack', {}, { key: '/s', children: [
    node('progress', { label: 'Done', value: 0.62, max: 1, format: 'percent' }, { key: '/pct' }),
    node('progress', { label: 'Steps', value: 6200, max: 10000 }, { key: '/plain' }),
  ] })));
  await settle();
  const words = (key: string): [string | null | undefined, string | null | undefined] => [p.el(key).querySelector('.oad-c-progress-amount')?.textContent, p.el(key).querySelector('progress')?.getAttribute('aria-valuetext')];
  assert.deepEqual(words('/pct'), ['62%', '62%']);
  assert.deepEqual(words('/plain'), ['6,200 of 10,000 (62%)', '6,200 of 10,000 (62%)']);
  await p.close();
});

test('tabs: a group that is the panel does not draw its title under the tab that carries it, and keeps its name and description', async () => {
  const panel = (title: string, description: string | null, key: string) =>
    node('group', { title, ...(description === null ? {} : { description }) }, { key, children: [node('text', { value: 'Inside.' }, { key: `${key}/t` })] });
  const p = paint(view(node('stack', {}, { key: '/s', children: [
    node('tabs', { selected: 0 }, { key: '/tabs', display: { selected: 0, tabs: [{ index: 0, label: 'Monthly' }, { index: 1, label: 'Yearly' }] }, children: [panel('Monthly', null, '/m')] }),
    node('tabs', { selected: 0 }, { key: '/tabs2', display: { selected: 0, tabs: [{ index: 0, label: 'Yearly' }] }, children: [panel('Yearly', 'Billed once a year.', '/y')] }),
    panel('Elsewhere', null, '/e'),
  ] })));
  await settle();
  const shown = (el: Element | null): string => styleOf(p, el).display;
  const title = (key: string): Element | null => p.el(key).querySelector('.oad-c-group-title');
  assert.equal(shown(title('/m')), 'none', 'the title is not drawn again under its tab');
  assert.equal(shown(p.el('/m').querySelector('.oad-c-group-head')), 'none', 'with no description nothing of the head is left to take room');
  assert.equal(p.el('/m').getAttribute('aria-labelledby'), title('/m')?.id, 'the title still names the group');
  assert.equal(title('/m')?.textContent, 'Monthly');
  assert.equal(shown(title('/y')), 'none');
  assert.notEqual(shown(p.el('/y').querySelector('.oad-c-group-head')), 'none', 'a description stays');
  assert.notEqual(shown(title('/e')), 'none', 'a group anywhere else draws its title');
  await p.close();
});

test('toggle: a hint is a line under the label that describes the switch, and the switch is named by its label alone', async () => {
  const p = paint(view(node('stack', {}, { key: '/s', children: [
    node('toggle', { label: 'Weekly summary', hint: 'Every Monday, by email.', value: true }, { key: '/with', writable: { value: 'bound' } }),
    node('toggle', { label: 'Dark mode', value: false }, { key: '/without', writable: { value: 'bound' } }),
  ] })));
  await settle();
  const input = p.el('/with').querySelector('input') as HTMLInputElement;
  const hint = p.el('/with').querySelector('.oad-c-switch-hint') as HTMLElement;
  assert.equal(hint.textContent, 'Every Monday, by email.');
  assert.equal(hint.hidden, false);
  assert.equal(input.getAttribute('aria-describedby'), hint.id);
  assert.equal(p.el('/with').querySelector(`#${input.getAttribute('aria-labelledby') ?? ''}`)?.textContent, 'Weekly summary');
  const plain = p.el('/without').querySelector('input') as HTMLInputElement;
  assert.equal(plain.getAttribute('aria-describedby'), null);
  assert.equal((p.el('/without').querySelector('.oad-c-switch-hint') as HTMLElement).hidden, true);
  await p.close();
});

test('stack: in a row the first text takes the room that is left, unless an each repeats it, so repeated siblings are drawn alike', async () => {
  const word = (w: string) => node('text', { value: w }, { key: `/r[${w}]`, pointer: '/surfaces/visual/views/home/body/children/0' });
  const p = paint(view(node('stack', {}, { key: '/s', children: [
    node('stack', { direction: 'horizontal', gap: 'small' }, { key: '/repeated', children: ['Lisbon', 'Porto', 'Faro'].map(word) }),
    node('stack', { direction: 'horizontal' }, { key: '/titled', children: [node('heading', { value: 'Plants' }, { key: '/h', pointer: '/a' }), node('button', { label: 'Add' }, { key: '/b', pointer: '/b' })] }),
    // Nodes that name no place in a definition are never taken for repeated ones.
    node('stack', { direction: 'horizontal' }, { key: '/unplaced', children: [node('text', { value: 'Flights' }, { key: '/f' }), node('stat', { label: 'Cost', value: 780 }, { key: '/v' })] }),
  ] })));
  await settle();
  const grow = (el: Element | null): string => styleOf(p, el).flexGrow;
  assert.equal(p.el('/repeated').hasAttribute('data-first-repeated'), true);
  assert.notEqual(grow(p.el('/r[Lisbon]')), '1', 'the first of the repeated words keeps its own width, as the others do');
  assert.equal(p.el('/titled').hasAttribute('data-first-repeated'), false);
  assert.equal(grow(p.el('/h')), '1', 'a title before a button still takes the room');
  assert.equal(p.el('/unplaced').hasAttribute('data-first-repeated'), false);
  assert.equal(grow(p.el('/f')), '1');
  await p.close();
});

test('grid: five or six columns are marked, and keep a rule of their own that lets each column narrow to 9rem before they fold', async () => {
  const cells = (n: number) => Array.from({ length: n }, (_, i) => node('text', { value: `Cell ${i}` }, { key: `/c${n}-${i}` }));
  const p = paint(view(node('stack', {}, { key: '/s', children: [2, 4, 5, 6].map((n) => node('grid', { columns: n }, { key: `/g${n}`, children: cells(n) })) })));
  await settle();
  const columns = (n: number): string => styleOf(p, p.el(`/g${n}`)).gridTemplateColumns;
  assert.deepEqual([2, 4, 5, 6].map((n) => p.el(`/g${n}`).getAttribute('data-columns')), ['2', '4', '5', '6']);
  for (const n of [2, 4]) assert.match(columns(n), /^repeat\(auto-fit, minmax\(max\(15rem, /, 'up to four columns, every grid folds by the same rule');
  for (const n of [5, 6]) assert.match(columns(n), /9rem/);
  assert.match(columns(6), /min\(15rem, /, 'narrower than six columns of 9rem, a grid folds as before');
  // Grids of figures keep their own rule.
  assert.match(BASE_CSS, /\.oad-c-grid:is\(\[data-columns="5"\], \[data-columns="6"\]\) \{[^}]*\}\n[\s\S]*\.oad-c-grid:has\(> \.oad-c-stat\) \{/);
  await p.close();
});

test('a path keeps its points that are two finite numbers, in order, and the scene keeps to the limit of points in all', () => {
  const [path] = shapesOf(node('canvas', { scene: [{ kind: 'path', id: 'p', points: [{ x: 0.1, y: 0.2 }, { x: 0.3 }, 'a point', null, { x: 0.4, y: Number.NaN }, { x: 0.5, y: 0.6, t: 3 }], closed: true, rotation: 45 }] as never }));
  assert.deepEqual(path?.points, [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.6 }]);
  assert.equal(path?.closed, true);
  assert.equal(path?.rotation, 0, 'a path has no rotation');
  assert.deepEqual(shapesOf(node('canvas', { scene: [{ kind: 'path', points: 'none' }] as never }))[0]?.points, []);
  // 30000 points, then 30000 more: the second path keeps the 20000 that fit, and a third keeps none.
  const line = (n: number) => ({ kind: 'path', points: Array.from({ length: n }, (_, i) => ({ x: i / n, y: 0.5 })) });
  const drawn = shapesOf(node('canvas', { scene: [line(30000), line(30000), { kind: 'circle', x: 0.5, y: 0.5, r: 0.1 }, line(5)] as never }));
  assert.deepEqual(drawn.map((s) => s.points.length), [30000, 20000, 0, 0]);
  assert.equal(drawn.length, 4, 'shapes after the limit of points are still drawn');
});

test('hitTest: a path is hit on its line, with the reach of a line, and inside its fill when it has one', () => {
  const scene = [
    { kind: 'path', id: 'stroke', points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.1 }, { x: 0.3, y: 0.3 }] },
    { kind: 'path', id: 'ring', points: [{ x: 0.5, y: 0.5 }, { x: 0.7, y: 0.5 }, { x: 0.7, y: 0.7 }, { x: 0.5, y: 0.7 }], closed: true, strokeWidth: 0.04 },
    { kind: 'path', id: 'patch', points: [{ x: 0.1, y: 0.6 }, { x: 0.3, y: 0.6 }, { x: 0.2, y: 0.9 }], fill: 'accent' },
    { kind: 'path', id: 'dot', points: [{ x: 0.9, y: 0.1 }], strokeWidth: 0.02 },
    { kind: 'path', id: 'empty', points: [] },
  ];
  assert.equal(hitTest(scene, 0.2, 0.1, 1), 'stroke', 'on the line');
  assert.equal(hitTest(scene, 0.3, 0.2, 1), 'stroke', 'on its second segment');
  assert.equal(hitTest(scene, 0.2, 0.111, 1), 'stroke', 'within the reach of a line');
  assert.equal(hitTest(scene, 0.2, 0.2, 1), null, 'an open path without a fill is not hit inside its bend');
  assert.equal(hitTest(scene, 0.5, 0.6, 1), 'ring', 'a closed path is hit on the segment that joins its last point to its first');
  assert.equal(hitTest(scene, 0.6, 0.6, 1), null, 'nor inside it without a fill');
  assert.equal(hitTest(scene, 0.2, 0.7, 1), 'patch', 'a filled path is hit inside');
  assert.equal(hitTest(scene, 0.2, 0.6, 1), 'patch', 'and on its line');
  assert.equal(hitTest(scene, 0.35, 0.95, 1), null);
  assert.equal(hitTest(scene, 0.905, 0.1, 1), 'dot', 'one point is hit as the dot it is drawn as');
  assert.equal(hitTest(scene, 0.95, 0.1, 1), null);
  // The aspect: y is a fraction of the height, the reach a fraction of the width.
  assert.equal(hitTest(scene, 0.2, 0.12, 2), 'stroke', 'on a canvas twice as wide as tall the reach covers twice the fraction of the height');
  assert.equal(hitTest(scene, 0.2, 0.13, 2), null);
  // Prepared shapes answer the same.
  const prepared = shapesOf(node('canvas', { scene: scene as never }));
  for (const [x, y] of [[0.2, 0.1], [0.2, 0.2], [0.5, 0.6], [0.6, 0.6], [0.2, 0.7], [0.905, 0.1]] as const) assert.equal(hitTest(prepared, x, y, 1), hitTest(scene, x, y, 1));
});

test('hitTest: a scene\'s shapes as an app wrote them, with the fields it leaves out, are hit as the canvas draws them', () => {
  const scene = [
    { kind: 'rect', id: 'board', x: 0, y: 0, width: 1, height: 1 },
    { kind: 'rect', id: 'bar', x: 0.4, y: 0.45, width: 0.2, height: 0.1, rotation: 90 },
    { kind: 'rect', id: 'gone', x: 0, y: 0, width: 0.1, height: 0.1, opacity: 0 },
    { kind: 'circle', id: 'ball', x: 0.5, y: 0.5, r: 0.05 },
    { kind: 'star', id: 'unknown', x: 0, y: 0 },
    'not a shape',
  ];
  assert.equal(hitTest(scene, 0.5, 0.5, 1), 'ball');
  assert.equal(hitTest(scene, 0.5, 0.58, 1), 'bar', 'a rotation is applied');
  assert.equal(hitTest(scene, 0.05, 0.05, 1), 'board', 'a shape that is not drawn is not hit');
  assert.equal(hitTest(scene, 0.9, 0.9, 1), 'board');
  assert.equal(hitTest(scene, 1.5, 0.5, 1), null);
  // Prepared shapes answer the same.
  const prepared = shapesOf(node('canvas', { scene: scene as never }));
  for (const [x, y] of [[0.5, 0.5], [0.5, 0.58], [0.05, 0.05], [0.9, 0.9], [1.5, 0.5]] as const) assert.equal(hitTest(prepared, x, y, 1), hitTest(scene, x, y, 1));
});
