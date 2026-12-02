/** Renderers of list, table, chart and canvas, against hand-built nodes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_CSS, columnDigits, hitTest, shapesOf } from '../src/index.ts';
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
  // Dates are compact: the year only when it is not this year, the full date in the element's title.
  const compact = /^Mar 1(, 2026)?$/;
  assert.deepEqual(cells(rows[0]!).filter((_, i) => i !== 2), ['Flights', '$320.00', 'Badge Flights']);
  assert.match(cells(rows[0]!)[2] ?? '', compact);
  assert.deepEqual(cells(rows[1]!).filter((_, i) => i !== 2), ['Hotel', '$1,200.50', 'Badge Hotel']);
  const time = rows[0]!.querySelector('td time') as HTMLElement;
  assert.equal(time.getAttribute('datetime'), '2026-03-01');
  assert.equal(time.getAttribute('title'), 'Mar 1, 2026');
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
  assert.equal(p.el('/t').querySelector('.oad-c-pager-text')?.textContent, '1 to 2 of 6');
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
  (v.views[0]!.root as { props: Record<string, unknown> }).props = { ...v.views[0]!.root!.props, selection: 'single' };
  const p = paint(v);
  assert.equal(p.el('/t').querySelectorAll('input[type="checkbox"]').length, 0);
  const table = p.el('/t').querySelector('table') as HTMLElement;
  assert.equal(table.getAttribute('role'), null, 'a table nobody can pick from keeps the table role');
  const row = table.querySelector('tbody tr') as HTMLElement;
  assert.equal(row.getAttribute('aria-selected'), null);
  assert.equal(row.getAttribute('tabindex'), null);
  await p.close();
});

function singleView(selected: string | null) {
  const v = tableView([{ id: '"a"', index: 0, name: 'Flights', amount: 320, selected: selected === 'a' }, { id: '"b"', index: 1, name: 'Hotel', amount: 1200.5, selected: selected === 'b' }, { id: '"c"', index: 2, name: 'Taxi', amount: 40 }], { pageCount: 1, pageSize: null });
  (v.views[0]!.root as { props: Record<string, unknown> }).props = { ...v.views[0]!.root!.props, selection: 'single' };
  return v;
}

test('table: with single selection the grid role, the whole row as the target, aria-selected and row keys, and no checkbox column', async () => {
  const p = paint(singleView('b'));
  const table = p.el('/t').querySelector('table') as HTMLElement;
  assert.equal(table.getAttribute('role'), 'grid');
  assert.equal(table.getAttribute('aria-multiselectable'), null);
  assert.equal(table.querySelectorAll('input[type="checkbox"]').length, 0);
  assert.equal(table.querySelectorAll('thead th').length, 4, 'no column for checkboxes');
  const rows = Array.from(table.querySelectorAll('tbody tr')) as HTMLElement[];
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-selected')), ['false', 'true', 'false']);
  // One row takes focus: the selected one.
  assert.deepEqual(rows.map((r) => r.getAttribute('tabindex')), ['-1', '0', '-1']);
  rows[1]!.focus();
  press(p.window, rows[1]!, 'ArrowDown');
  assert.equal(p.root.activeElement(), rows[2]);
  assert.deepEqual(rows.map((r) => r.getAttribute('tabindex')), ['-1', '-1', '0']);
  press(p.window, rows[2]!, 'Enter');
  press(p.window, rows[2]!, 'Home');
  assert.equal(p.root.activeElement(), rows[0]);
  press(p.window, rows[0]!, ' ');
  (rows[1]!.querySelector('td') as HTMLElement).click();
  await settle();
  assert.deepEqual(p.session.requests.map((c) => [c.name, c.payload]), [['select', { index: 2 }], ['select', { index: 0 }], ['select', { index: 1 }]]);
  // Without a selection the first row is the one to Tab to.
  p.session.push(singleView(null));
  await settle();
  (p.root.activeElement() as HTMLElement | null)?.blur();
  p.session.push(singleView(null));
  await settle();
  assert.equal(rows[0]!.getAttribute('tabindex'), '0');
  await p.close();
});

test('table: multiple selection adds a slim checkbox column and marks the grid as multi-selectable', async () => {
  const p = paint(tableView([{ id: '"a"', index: 0, name: 'Flights', amount: 320, selected: true }, { id: '"b"', index: 1, name: 'Hotel', amount: 1200.5 }]));
  const table = p.el('/t').querySelector('table') as HTMLElement;
  assert.equal(table.getAttribute('role'), 'grid');
  assert.equal(table.getAttribute('aria-multiselectable'), 'true');
  assert.ok(p.el('/t').hasAttribute('data-multiple'));
  const rows = Array.from(table.querySelectorAll('tbody tr')) as HTMLElement[];
  assert.deepEqual(rows.map((r) => r.getAttribute('aria-selected')), ['true', 'false']);
  assert.deepEqual(rows.map((r) => (r.querySelector('input') as HTMLInputElement).getAttribute('aria-label')), ['Select Flights', 'Select Hotel']);
  assert.equal(rows[0]!.getAttribute('tabindex'), null, 'the checkboxes take focus, not the rows');
  await p.close();
});

test('table: cells by format: numbers right-aligned, booleans as a mark with words, long text kept whole in a title, empty values named', async () => {
  const cols = [
    { field: 'name', label: 'Name' },
    { field: 'n', label: 'Count', format: 'number' },
    { field: 'paid', label: 'Paid', format: 'boolean' },
    { field: 'at', label: 'At', format: 'datetime' },
  ];
  const long = 'A finding that goes on for a long while, long enough that the cell cannot show all of it on two lines of a narrow column.';
  const v = view(node('table', { label: 'Things', columns: cols as never }, {
    key: '/t',
    display: { rows: [{ id: '1', index: 0, selected: false, cells: [{ field: 'name', value: long, slot: null }, { field: 'n', value: 1234.5, slot: null }, { field: 'paid', value: true, slot: null }, { field: 'at', value: '2026-03-01T09:30:00Z', slot: null }] }, { id: '2', index: 1, selected: false, cells: [{ field: 'name', value: 'Short', slot: null }, { field: 'n', value: null, slot: null }, { field: 'paid', value: false, slot: null }, { field: 'at', value: null, slot: null }] }], count: 2, page: 1, pageCount: 1, pageSize: null, total: 2, sort: null, complete: true } as never,
  }));
  const p = paint(v, { locale: 'en-US', timeZone: 'UTC' });
  const rows = Array.from(p.el('/t').querySelectorAll('tbody tr')) as HTMLElement[];
  const td = (r: number, c: number) => rows[r]!.querySelectorAll('td')[c] as HTMLElement;
  assert.equal(td(0, 0).getAttribute('data-first'), '');
  assert.equal(td(0, 0).querySelector('.oad-c-cell-text')?.getAttribute('title'), long);
  assert.ok(td(0, 0).hasAttribute('data-long'));
  assert.equal(td(1, 0).hasAttribute('data-long'), false);
  assert.equal(td(0, 1).getAttribute('data-numeric'), '');
  assert.equal(td(0, 1).textContent, '1,234.5');
  assert.equal((p.el('/t').querySelectorAll('thead th')[1] as HTMLElement).getAttribute('data-numeric'), '');
  assert.ok(td(0, 2).querySelector('svg[data-icon="check"]') !== null);
  assert.equal(td(0, 2).textContent, 'Yes');
  assert.equal(td(1, 2).textContent, 'No');
  assert.equal(td(1, 2).querySelector('svg'), null);
  assert.match(td(0, 3).textContent ?? '', /^Mar 1(, 2026)?, 9:30 AM$/);
  assert.equal(td(1, 1).textContent, 'none');
  await p.close();
});

test('table: one compact paging line, and a table that is the main content scrolls inside its own box', async () => {
  const p = paint(tableView([{ id: '"a"', index: 0, name: 'A', amount: 1 }, { id: '"b"', index: 1, name: 'B', amount: 2 }], { page: 2, pageCount: null, total: null }));
  assert.equal(p.el('/t').querySelector('.oad-c-pager-text')?.textContent, '3 to 4');
  assert.equal((p.el('/t').querySelector('[data-action="previous-page"]') as HTMLElement).getAttribute('aria-label'), 'Previous page');
  assert.ok(p.el('/t').hasAttribute('data-main'));
  await p.close();
  const inCard = paint(view(node('group', { title: 'Costs', emphasis: 'high' }, { key: '/g', children: [tableView([]).views[0]!.root!] })));
  assert.equal(inCard.el('/t').hasAttribute('data-main'), false, 'inside a card the table sits flush and the page scrolls');
  // An empty table says so inside the same box, under its header.
  const box = inCard.el('/t').querySelector('.oad-c-table-box') as HTMLElement;
  assert.ok(box.contains(inCard.el('/t').querySelector('.oad-c-empty')));
  assert.equal((inCard.el('/t').querySelector('thead') as HTMLElement).hidden, false);
  await inCard.close();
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

test('chart: help for the keys is given to assistive technology and is not part of the drawing until the plot has keyboard focus', async () => {
  const p = paint(chartView('line'));
  const plot = p.el('/c').querySelector('.oad-c-chart-plot') as HTMLElement;
  const hint = p.el('/c').querySelector('.oad-c-chart-hint') as HTMLElement;
  assert.equal(plot.getAttribute('aria-describedby'), hint.id);
  assert.equal(hint.textContent, 'Use the arrow keys to move between values, Enter to select one and Escape to clear the selection.');
  // The base stylesheet hides it unless the plot before it has keyboard focus.
  assert.match(BASE_CSS, /\.oad-c-chart-hint:not\(\.oad-c-chart-plot:focus-visible ~ \.oad-c-chart-hint\) \{ position: absolute !important;[^}]*clip-path: inset\(50%\)/);
  assert.match(BASE_CSS, /\.oad-c-chart-plot:focus-visible ~ \.oad-c-chart-hint \{/);
  // One series needs no legend.
  p.session.push(view(node('chart', { kind: 'bar', label: 'One', category: 'label', items: [{ label: 'a', v: 1 }] as never, series: [{ field: 'v', label: 'V' }] as never }, { key: '/c' })));
  await settle();
  assert.equal((p.el('/c').querySelector('.oad-c-legend') as HTMLElement).hidden, true);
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

/** A canvas whose session holds back the answer to every move until the test lets it go, in order. */
function heldCanvas(): { p: ReturnType<typeof paint>; pointer(type: string, x: number): void; release(): void; sent(): string[] } {
  const p = paint(view(node('canvas', { label: 'Board', scene: scene as never }, { key: '/c', events: ['pointer'], handled: ['pointer'] })));
  const held: (() => void)[] = [];
  p.session.reply = (c) => (c.name === 'pointer' && (c.payload as { phase?: string }).phase === 'move' ? new Promise((resolve) => held.push(() => resolve({ ok: true }))) : { ok: true });
  const board = p.el('/c').querySelector('canvas') as HTMLCanvasElement;
  return {
    p,
    pointer: (type, x) => board.dispatchEvent(new p.window.PointerEvent(type, { bubbles: true, clientX: x, clientY: 0.5, pointerId: 1 }) as unknown as Event),
    release: () => held.shift()?.(),
    sent: () => p.session.requests.map((c) => `${(c.payload as { phase: string }).phase} ${(c.payload as { x: number }).x}`),
  };
}

test('canvas: the move still waiting when the pointer is released is sent before the release, and only the newest waits', async () => {
  const t = heldCanvas();
  t.pointer('pointerdown', 0.1);
  t.pointer('pointermove', 0.2);
  t.pointer('pointermove', 0.3);
  t.pointer('pointermove', 0.4);
  await settle();
  assert.deepEqual(t.sent(), ['down 0.1', 'move 0.2'], 'while the first move is on its way, the others wait');
  t.pointer('pointerup', 0.4);
  await settle();
  assert.deepEqual(t.sent(), ['down 0.1', 'move 0.2', 'move 0.4', 'up 0.4'], 'the newest waiting move goes before the release; the one it replaced never goes');
  t.release();
  t.release();
  await settle();
  assert.equal(t.sent().length, 4, 'nothing more once the answers come');
  // A move while the last one is still on its way waits, as any move does, and goes when the answers are in.
  t.pointer('pointerdown', 0.5);
  t.pointer('pointermove', 0.6);
  t.pointer('pointermove', 0.7);
  await settle();
  assert.deepEqual(t.sent().slice(4), ['down 0.5', 'move 0.6']);
  t.release();
  await settle();
  assert.deepEqual(t.sent().slice(4), ['down 0.5', 'move 0.6', 'move 0.7']);
  t.release();
  await t.p.close();
});

test('canvas: after a cancel the waiting move is dropped, and a canvas taken away in a drag sends nothing more', async () => {
  const t = heldCanvas();
  t.pointer('pointerdown', 0.1);
  t.pointer('pointermove', 0.2);
  t.pointer('pointermove', 0.3);
  t.pointer('pointercancel', 0.3);
  await settle();
  t.release();
  await settle();
  assert.deepEqual(t.sent(), ['down 0.1', 'move 0.2', 'cancel 0.3']);
  await t.p.close();

  const r = heldCanvas();
  r.pointer('pointerdown', 0.1);
  r.pointer('pointermove', 0.2);
  r.pointer('pointermove', 0.3);
  await settle();
  const board = r.p.el('/c').querySelector('canvas') as HTMLCanvasElement;
  r.p.session.push(view(node('text', { text: 'Done' }, { key: '/t' })));
  await settle();
  assert.equal(board.isConnected, false, 'the canvas is gone');
  board.dispatchEvent(new r.p.window.PointerEvent('pointerup', { bubbles: true, clientX: 0.3, clientY: 0.5, pointerId: 1 }) as unknown as Event);
  r.release();
  await settle();
  assert.deepEqual(r.sent(), ['down 0.1', 'move 0.2'], 'neither the waiting move nor the release reaches a control that is gone');
  await r.p.close();
});

test('canvas: a pointer event names the path under it, on its line or inside its fill', async () => {
  const paths = [
    { kind: 'path', id: 'stroke', points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.2 }] },
    { kind: 'path', id: 'patch', points: [{ x: 0.6, y: 0.2 }, { x: 0.9, y: 0.2 }, { x: 0.75, y: 0.8 }], fill: 'accent' },
  ];
  const p = paint(view(node('canvas', { label: 'Board', aspect: 2, scene: paths as never }, { key: '/c', events: ['pointer'], handled: ['pointer'] })));
  const board = p.el('/c').querySelector('canvas') as HTMLCanvasElement;
  const pointer = (type: string, x: number, y: number) => board.dispatchEvent(new p.window.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1 }) as unknown as Event);
  pointer('pointerdown', 0.25, 0.2);
  pointer('pointerup', 0.25, 0.2);
  await settle();
  pointer('pointerdown', 0.75, 0.4);
  pointer('pointerup', 0.25, 0.5);
  await settle();
  assert.deepEqual(p.session.requests.map((c) => c.payload), [
    { phase: 'down', x: 0.25, y: 0.2, target: 'stroke' },
    { phase: 'up', x: 0.25, y: 0.2, target: 'stroke' },
    { phase: 'down', x: 0.75, y: 0.4, target: 'patch' },
    { phase: 'up', x: 0.25, y: 0.5, target: null },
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

test('numbers in one column share their decimals: money with cents anywhere keeps two, whole money stays whole', async () => {
  assert.equal(columnDigits('currency', [320, 1200.5]), 2);
  assert.equal(columnDigits('currency', [320, 1200]), 0);
  assert.equal(columnDigits('number', [250, 24.05, 3.1]), 2, 'a column whose money fell back to plain numbers still lines up');
  assert.equal(columnDigits('number', [1, 2, 3]), 0);
  assert.equal(columnDigits('text', [1.5]), undefined);
  const p = paint(tableView([{ id: '"a"', index: 0, name: 'Flights', amount: 320 }, { id: '"b"', index: 1, name: 'Hotel', amount: 1200 }]), { locale: 'en-US' });
  const amounts = Array.from(p.el('/t').querySelectorAll('tbody td[data-cell="f:amount"]')).map((td) => td.textContent);
  assert.deepEqual(amounts, ['$320', '$1,200']);
  await p.close();
});

test('a control in a cell under a header shows no label of its own and keeps it for assistive technology', async () => {
  const headed = [{ field: 'name', label: 'Task' }, { field: 'done', label: 'Done', format: 'custom' }, { field: 'remove', label: 'Remove', format: 'custom' }];
  const p = paint(
    view(node('table', { label: 'Checklist', columns: headed as never }, {
      key: '/c',
      display: { rows: [{ id: '"a"', index: 0, selected: false, cells: [{ field: 'name', value: 'Flights to Lisbon', slot: null }, { field: 'done', value: false, slot: 'a/done' }, { field: 'remove', value: null, slot: 'a/remove' }] }], count: 1, complete: true } as never,
      slots: {
        cell: [
          { id: 'a/done', nodes: [node('toggle', { label: 'Flights to Lisbon booked', value: false }, { key: '/c/done' })] },
          { id: 'a/remove', nodes: [node('button', { label: 'Remove Flights to Lisbon', icon: 'delete' }, { key: '/c/remove' })] },
        ],
      },
    })),
  );
  const toggleLabel = p.el('/c/done').querySelector('.oad-c-switch-label') as HTMLElement;
  assert.equal(toggleLabel.textContent, 'Flights to Lisbon booked', 'the name stays');
  assert.ok(toggleLabel.classList.contains('oad-visually-hidden'), 'but is not shown in the cell');
  const remove = p.el('/c/remove');
  assert.equal(remove.textContent, 'Remove Flights to Lisbon');
  assert.ok((remove.querySelector('.oad-c-button-icon + span') as HTMLElement).classList.contains('oad-visually-hidden'), 'a button with an icon shows the icon alone');
  await p.close();
  const outside = paint(view(node('toggle', { label: 'Notify me', value: false }, { key: '/t' })));
  assert.equal(outside.el('/t').querySelector('.oad-c-switch-label')?.classList.contains('oad-visually-hidden'), false, 'outside a table the label shows');
  await outside.close();
});
