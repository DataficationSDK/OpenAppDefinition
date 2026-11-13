/** Renderers of list, table, chart and canvas, against hand-built nodes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hitTest, shapesOf } from '../src/index.ts';
import { fire, node, paint, press, settle, view } from './paint-helpers.ts';

const itemNode = (id: string, text: string) => ({ id, nodes: [node('text', { value: text }, { key: `/l/item[${id}]` })] });

test('list: one item per slot instance in order, the empty state, and picking by position when handled', async () => {
  const list = (ids: string[], extra: Record<string, unknown> = {}) =>
    view(node('list', { label: 'Tasks', empty: 'Nothing yet.' }, { key: '/l', events: ['select'], handled: ['select'], display: { count: ids.length }, slots: { item: ids.map((i) => itemNode(i, `Task ${i}`)) }, ...extra }));
  const p = paint(list(['a', 'b', 'c']));
  const ul = p.el('/l').querySelector('ul') as HTMLElement;
  assert.equal(ul.getAttribute('role'), 'list');
  assert.equal(ul.getAttribute('aria-label'), 'Tasks');
  const items = Array.from(ul.children) as HTMLElement[];
  assert.deepEqual(items.map((li) => li.textContent), ['Task a', 'Task b', 'Task c']);
  items[2]!.click();
  press(p.window, items[0]!, 'Enter');
  press(p.window, items[0]!, 'ArrowDown');
  await settle();
  assert.equal(p.root.activeElement(), items[1]);
  assert.deepEqual(p.session.requests, [{ kind: 'event', key: '/l', name: 'select', payload: { index: 2 } }, { kind: 'event', key: '/l', name: 'select', payload: { index: 0 } }]);
  // Reordered: the same elements move.
  p.session.push(list(['c', 'a']));
  await settle();
  const after = Array.from(ul.children);
  assert.equal(after[0], items[2]);
  assert.equal(after[1], items[0]);
  assert.equal(items[1]!.isConnected, false);
  p.session.push(list([]));
  await settle();
  assert.equal((p.el('/l').querySelector('.oad-c-empty') as HTMLElement).hidden, false);
  assert.equal(p.el('/l').querySelector('.oad-c-empty')?.textContent, 'Nothing yet.');
  // Not handled: items are not offered as choices.
  p.session.push(list(['x'], { handled: [] }));
  await settle();
  (ul.firstElementChild as HTMLElement).click();
  await settle();
  assert.equal(p.session.requests.length, 2);
  assert.equal((ul.firstElementChild as HTMLElement).getAttribute('tabindex'), null);
  await p.close();
});

const columns = [
  { field: 'name', label: 'Name', sortable: true },
  { field: 'amount', label: 'Amount', format: 'currency', currency: 'USD', sortable: true },
  { field: 'when', label: 'When', format: 'date' },
  { field: 'status', label: 'Status', format: 'custom' },
];

function tableView(rows: { id: string; index: number; selected?: boolean; name: string; amount: number }[], display: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return view(node('table', { label: 'Costs', columns: columns as never, selection: 'multiple', empty: 'No costs.' }, {
    key: '/t',
    events: ['select', 'sort', 'page'],
    handled: ['select'],
    writable: { sort: 'local', page: 'local', selected: 'local' },
    display: {
      rows: rows.map((r) => ({ id: r.id, index: r.index, selected: r.selected === true, cells: [{ field: 'name', value: r.name, slot: null }, { field: 'amount', value: r.amount, slot: null }, { field: 'when', value: '2026-03-01', slot: null }, { field: 'status', value: 'ok', slot: `${r.id}/status` }] })),
      count: rows.length,
      page: 1,
      pageCount: 3,
      pageSize: 2,
      total: 6,
      sort: { field: 'amount', direction: 'asc' },
      complete: true,
      ...display,
    } as never,
    slots: { cell: rows.map((r) => ({ id: `${r.id}/status`, nodes: [node('badge', { label: `Badge ${r.name}` }, { key: `/t/cell[${r.id}/status]` })] })) },
    ...extra,
  }));
}

test('table: real table markup, sortable headings with aria-sort, formatted cells, cell slots, paging and selection by position', async () => {
  const p = paint(tableView([{ id: '"a"', index: 4, name: 'Flights', amount: 320 }, { id: '"b"', index: 1, name: 'Hotel', amount: 1200.5, selected: true }]), { locale: 'en-US' });
  const table = p.el('/t').querySelector('table') as HTMLTableElement;
  assert.equal(table.querySelector('caption')?.textContent, 'Costs');
  const heads = Array.from(table.querySelectorAll('thead th')) as HTMLElement[];
  assert.deepEqual(heads.map((h) => h.getAttribute('scope')), ['col', 'col', 'col', 'col', 'col']);
  assert.deepEqual(heads.map((h) => h.getAttribute('aria-sort')), [null, 'none', 'ascending', null, null]);
  const rows = Array.from(table.querySelectorAll('tbody tr')) as HTMLElement[];
  assert.equal(rows.length, 2);
  const cells = (r: HTMLElement) => Array.from(r.querySelectorAll('td')).slice(1).map((td) => td.textContent);
  assert.deepEqual(cells(rows[0]!), ['Flights', '$320.00', 'Mar 1, 2026', 'Badge Flights']);
  assert.deepEqual(cells(rows[1]!), ['Hotel', '$1,200.50', 'Mar 1, 2026', 'Badge Hotel']);
  assert.equal((rows[1]!.querySelector('input') as HTMLInputElement).checked, true);
  assert.equal(rows[1]!.hasAttribute('data-selected'), true);
  (heads[2]!.querySelector('button') as HTMLButtonElement).click();
  (heads[1]!.querySelector('button') as HTMLButtonElement).click();
  (p.el('/t').querySelector('[data-action="next-page"]') as HTMLButtonElement).click();
  const box = rows[0]!.querySelector('input') as HTMLInputElement;
  box.checked = true;
  fire(p.window, box, 'change');
  press(p.window, rows[1]!.querySelector('input') as HTMLInputElement, 'Enter');
  (rows[0]!.querySelector('td:nth-child(2)') as HTMLElement).click();
  await settle();
  assert.deepEqual(p.session.requests.map((c) => [c.name, c.payload]), [
    ['sort', { field: 'amount', direction: 'desc' }],
    ['sort', { field: 'name', direction: 'asc' }],
    ['page', { page: 2 }],
    ['select', { index: 4 }],
    ['select', { index: 1 }],
    ['select', { index: 4 }],
  ]);
  assert.equal((p.el('/t').querySelector('[data-action="previous-page"]') as HTMLButtonElement).disabled, true);
  assert.match(p.el('/t').querySelector('.oad-c-pager-text')?.textContent ?? '', /Page 1 of 3/);
  // Rows keep their elements across a new order.
  p.session.push(tableView([{ id: '"b"', index: 1, name: 'Hotel', amount: 1200.5 }, { id: '"a"', index: 4, name: 'Flights', amount: 320 }]));
  await settle();
  const again = Array.from(table.querySelectorAll('tbody tr'));
  assert.equal(again[0], rows[1]);
  assert.equal(again[1], rows[0]);
  p.session.push(tableView([], { pageCount: 1, count: 0 }));
  await settle();
  assert.equal((p.el('/t').querySelector('.oad-c-empty') as HTMLElement).hidden, false);
  assert.equal((p.el('/t').querySelector('.oad-c-pager') as HTMLElement).hidden, true);
  await p.close();
});

test('table: without a handler, a binding or several allowed, rows are not offered for picking', async () => {
  const v = tableView([{ id: '"a"', index: 0, name: 'A', amount: 1 }], {}, { handled: [] });
  (v.root as { props: Record<string, unknown> }).props = { ...v.root!.props, selection: 'single' };
  const p = paint(v);
  assert.equal(p.el('/t').querySelectorAll('input[type="checkbox"]').length, 0);
  await p.close();
});

function chartView(kind: string, extra: Record<string, unknown> = {}) {
  return view(node('chart', {
    kind,
    label: 'Tickets',
    category: 'label',
    items: [{ label: 'Urgent', open: 3, waiting: 1 }, { label: 'High', open: 11, waiting: 3 }, { label: 'Normal', open: 22, waiting: 7 }] as never,
    series: [{ field: 'open', label: 'Waiting on us', color: 'category1' }, { field: 'waiting', label: 'Waiting on the customer' }] as never,
    stacked: kind === 'bar',
  }, { key: '/c', events: ['select'], handled: ['select'], ...extra }));
}

test('chart: every kind is drawn as SVG built from the allowlist; marks are named, picked by pointer and keyboard', async () => {
  for (const kind of ['bar', 'line', 'area', 'scatter', 'pie']) {
    const p = paint(chartView(kind), { locale: 'en-US' });
    const fig = p.el('/c');
    assert.equal(fig.localName, 'figure', kind);
    assert.equal(fig.querySelector('figcaption')?.textContent, 'Tickets');
    const svg = fig.querySelector('svg') as SVGElement;
    assert.ok(svg !== null, kind);
    const marks = Array.from(fig.querySelectorAll('.oad-c-mark'));
    assert.equal(marks.length, kind === 'pie' ? 3 : kind === 'scatter' ? 0 : 6, kind);
    for (const m of marks) assert.ok((m.getAttribute('aria-label') ?? '').length > 0);
    // The data as a table, for everyone.
    const rows = Array.from(fig.querySelectorAll('details table tbody tr'));
    assert.equal(rows.length, 3, kind);
    assert.match(rows[1]!.textContent ?? '', kind === 'scatter' ? /11/ : /High/);
    if (marks.length > 0) {
      (marks[marks.length - 1] as Element).dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }) as unknown as Event);
      const plot = fig.querySelector('.oad-c-chart-plot') as HTMLElement;
      press(p.window, plot, 'Home');
      press(p.window, plot, 'ArrowRight');
      press(p.window, plot, 'Enter');
      await settle();
      const last = kind === 'pie' ? { index: 2, series: 'open' } : { index: 2, series: 'waiting' };
      assert.deepEqual(p.session.requests.map((c) => [c.name, c.payload]), [['select', last], ['select', { index: 1, series: 'open' }]], kind);
      assert.ok((plot.getAttribute('aria-activedescendant') ?? '').length > 0);
    }
    await p.close();
  }
});

test('chart: series colours name design tokens through custom properties; nothing is picked when select is not handled', async () => {
  const p = paint(chartView('bar', { handled: [] }));
  const bar = p.el('/c').querySelector('.oad-c-bar') as SVGElement;
  assert.match(bar.style.getPropertyValue('fill'), /^var\(--oad-color-category1, var\(--oad-ui-accent\)\)$/);
  bar.dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }) as unknown as Event);
  press(p.window, p.el('/c').querySelector('.oad-c-chart-plot') as HTMLElement, 'Enter');
  await settle();
  assert.equal(p.session.requests.length, 0);
  assert.match(p.el('/c').textContent ?? '', /Use the arrow keys to move between values\./);
  await p.close();
});

test('chart: a scatter plot uses the category field as numbers', async () => {
  const p = paint(view(node('chart', { kind: 'scatter', label: 'Size and price', category: 'size', items: [{ size: 10, price: 3 }, { size: 20, price: 5 }] as never, series: [{ field: 'price', label: 'Price' }] as never }, { key: '/c', events: ['select'] })));
  assert.equal(p.el('/c').querySelectorAll('.oad-c-point').length, 2);
  await p.close();
});

const scene = [
  { kind: 'rect', id: 'board', x: 0, y: 0, width: 1, height: 1, fill: 'surface' },
  { kind: 'circle', id: 'ball', x: 0.5, y: 0.5, r: 0.1, fill: 'accent' },
  { kind: 'text', x: 0.5, y: 0.1, text: 'Score <b>1</b>', size: 0.05 },
  { kind: 'image', id: 'pic', x: 0.8, y: 0.8, width: 0.1, height: 0.1, source: null },
];

test('canvas: labelled and summarised, pointer positions as fractions with the topmost named shape, listed keys only', async () => {
  const p = paint(view(node('canvas', { label: 'Board', summary: 'Ball in the middle.', aspect: 2, keys: ['ArrowLeft', 'Space', 'Tab'], scene: scene as never }, { key: '/c', events: ['pointer', 'key'], handled: ['pointer', 'key'], blocked: [{ prop: 'scene', path: '/3/source', code: 'egress.denied' }] })));
  const board = p.el('/c').querySelector('canvas') as HTMLCanvasElement;
  assert.equal(board.getAttribute('role'), 'application');
  assert.equal(board.getAttribute('aria-label'), 'Board');
  const summary = p.el('/c').querySelector(`#${board.getAttribute('aria-describedby')}`) ?? (p.root.shadow as ShadowRoot).getElementById(board.getAttribute('aria-describedby') ?? '');
  assert.equal(summary?.textContent, 'Ball in the middle.');
  assert.equal((p.el('/c').querySelector('.oad-c-canvas-frame') as HTMLElement).style.getPropertyValue('aspect-ratio').replace(' / 1', ''), '2');
  const pointer = (type: string, x: number, y: number) => board.dispatchEvent(new p.window.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1 }) as unknown as Event);
  pointer('pointerdown', 0.5, 0.5);
  pointer('pointermove', 0.1, 0.1);
  pointer('pointerup', 0.1, 0.1);
  pointer('pointermove', 0.2, 0.2);
  press(p.window, board, 'ArrowLeft');
  press(p.window, board, ' ', {}, 'keyup');
  press(p.window, board, 'Tab');
  press(p.window, board, 'x');
  await settle();
  assert.deepEqual(p.session.requests.map((c) => [c.name, c.payload]), [
    ['pointer', { phase: 'down', x: 0.5, y: 0.5, target: 'ball' }],
    ['pointer', { phase: 'move', x: 0.1, y: 0.1, target: 'board' }],
    ['pointer', { phase: 'up', x: 0.1, y: 0.1, target: 'board' }],
    ['key', { key: 'ArrowLeft', phase: 'down', repeat: false }],
    ['key', { key: 'Space', phase: 'up', repeat: false }],
  ]);
  await p.close();
});

test('canvas: hit testing follows drawing order, rotation and the aspect; blocked image sources are never kept', () => {
  const shapes = shapesOf(node('canvas', { scene: scene as never }, { blocked: [{ prop: 'scene', path: '/3/source', code: 'egress.denied' }] }));
  assert.equal(shapes[3]?.source, undefined);
  assert.equal(hitTest(shapes, 0.5, 0.5, 2), 'ball');
  assert.equal(hitTest(shapes, 0.05, 0.9, 2), 'board');
  assert.equal(hitTest(shapes, 0.85, 0.85, 2), 'pic');
  assert.equal(hitTest(shapes, 1.5, 0.5, 2), null);
  const rotated = shapesOf(node('canvas', { scene: [{ kind: 'rect', id: 'r', x: 0.4, y: 0.45, width: 0.2, height: 0.1, rotation: 90 }] as never }));
  assert.equal(hitTest(rotated, 0.5, 0.5, 1), 'r');
  assert.equal(hitTest(rotated, 0.5, 0.58, 1), 'r');
  assert.equal(hitTest(rotated, 0.58, 0.5, 1), null);
  const remote = shapesOf(node('canvas', { scene: [{ kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'https://img.example.com/a.png' }] as never }));
  assert.equal(remote[0]?.source, 'https://img.example.com/a.png');
});

test('canvas: without handlers it is an image that takes no keys or pointer', async () => {
  const p = paint(view(node('canvas', { label: 'Picture', keys: ['a'], scene: scene as never }, { key: '/c', events: ['pointer', 'key'] })));
  const board = p.el('/c').querySelector('canvas') as HTMLCanvasElement;
  assert.equal(board.getAttribute('role'), 'img');
  assert.equal(board.getAttribute('tabindex'), '-1');
  board.dispatchEvent(new p.window.PointerEvent('pointerdown', { bubbles: true, clientX: 0.5, clientY: 0.5, pointerId: 1 }) as unknown as Event);
  press(p.window, board, 'a');
  await settle();
  assert.equal(p.session.requests.length, 0);
  await p.close();
});
