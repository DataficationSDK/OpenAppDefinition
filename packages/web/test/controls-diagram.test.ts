/**
 * The diagram renderer against hand-built nodes: bands, lines and boxes are
 * drawn; a box is selected by a press and by the keyboard, and the selection
 * comes back through the tree; highlight and selection keep some parts strong
 * and dim the rest; the list says the same in words; the empty state, data
 * the painter must leave out, and what the presenter left out; and the names
 * assistive technology reads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Json, ViewNode } from '@openappdefinition/view';
import { node, paint, press, settle, view } from './paint-helpers.ts';

const BOXES: Json = [
  { id: 'buyer', label: 'Buyer', kind: 'person', group: 'people' },
  { id: 'web', label: 'Web shop', detail: 'Next.js', group: 'front' },
  { id: 'api', label: 'Orders API', detail: 'Node.js', group: 'back' },
  { id: 'db', label: 'Orders', detail: 'PostgreSQL', group: 'back', kind: 'store' },
  { id: 'pay', label: 'Card payments', group: 'back', kind: 'outside' },
];
const CONNECTIONS: Json = [
  { from: 'buyer', to: 'web', label: 'buys' },
  { from: 'web', to: 'api', label: 'REST', id: 'rest' },
  { from: 'api', to: 'db', style: 'dashed' },
  { from: 'api', to: 'pay', arrows: 'both' },
];
const GROUPS: Json = [{ id: 'people', label: 'People' }, { id: 'front', label: 'Front end' }, { id: 'back', label: 'Back end' }];

function diagramNode(props: Record<string, Json> = {}, extra: Partial<ViewNode> = {}): ViewNode {
  return node('diagram', { label: 'How an order is placed', boxes: BOXES, connections: CONNECTIONS, groups: GROUPS, highlight: [], selected: null, ...props }, { key: '/d', events: ['select'], handled: ['select'], accessibility: { role: 'figure', alternateRoles: ['img'], label: 'How an order is placed', keyboard: [] }, ...extra });
}

const box = (p: ReturnType<typeof paint>, id: string): HTMLButtonElement => p.q<HTMLButtonElement>(`.oad-c-diagram-box[data-id="${id}"]`);

test('diagram: bands, lines, labels and boxes are drawn from the allowlist, with the title and a list for people who cannot see it', async () => {
  const p = paint(view(diagramNode()));
  await settle();
  const fig = p.el('/d');
  assert.equal(fig.localName, 'figure');
  assert.equal(fig.querySelector('figcaption')?.textContent, 'How an order is placed');
  const plot = fig.querySelector('.oad-c-diagram-plot') as HTMLElement;
  assert.equal(plot.getAttribute('role'), 'group');
  assert.equal(plot.getAttribute('aria-roledescription'), 'diagram');
  assert.equal(plot.getAttribute('aria-labelledby'), fig.querySelector('figcaption')?.id);
  assert.equal(p.qa('.oad-c-diagram-band').length, 3);
  assert.deepEqual(p.qa('.oad-c-diagram-band-name').map((n) => n.textContent), ['People', 'Front end', 'Back end']);
  assert.equal(p.qa('.oad-c-diagram-link').length, 4);
  assert.equal(p.qa('.oad-c-diagram-link[data-style="dashed"]').length, 1);
  assert.deepEqual(p.qa('.oad-c-diagram-tag').map((t) => t.textContent), ['buys', 'REST']);
  assert.ok(p.qa('.oad-c-diagram-tag').every((t) => t.getAttribute('aria-hidden') === 'true'), 'labels are in the names of the boxes, not read twice');
  const boxes = p.qa<HTMLButtonElement>('.oad-c-diagram-box');
  assert.deepEqual(boxes.map((b) => b.getAttribute('data-id')).sort(), ['api', 'buyer', 'db', 'pay', 'web']);
  assert.ok(boxes.every((b) => b.localName === 'button' && b.type === 'button'));
  assert.deepEqual(boxes.map((b) => b.getAttribute('data-kind')).sort(), ['box', 'box', 'outside', 'person', 'store']);
  assert.ok(box(p, 'buyer').querySelector('svg.oad-icon'), 'a person shows a small figure');
  assert.ok(box(p, 'db').querySelector('svg.oad-c-diagram-shape ellipse'), 'a store is drawn as a cylinder');
  assert.equal(box(p, 'web').querySelector('.oad-c-diagram-label')?.textContent, 'Web shop');
  assert.equal(box(p, 'web').querySelector('.oad-c-diagram-detail')?.textContent, 'Next.js');
  assert.equal(fig.querySelectorAll('script, foreignObject, use, image, iframe, [onclick]').length, 0);
  // The list: groups as headings, each box with its detail and its connections in words.
  const list = fig.querySelector('details.oad-c-diagram-list') as HTMLDetailsElement;
  assert.equal(list.querySelector('summary')?.textContent, 'Show as list');
  assert.deepEqual(Array.from(list.querySelectorAll('h4')).map((h) => h.textContent), ['People', 'Front end', 'Back end']);
  const api = Array.from(list.querySelectorAll(':scope > div > ul > li')).find((li) => li.textContent?.startsWith('Orders API')) as HTMLElement;
  assert.deepEqual(Array.from(api.querySelectorAll('li')).map((li) => li.textContent), ['From Web shop: REST', 'To Orders', 'With Card payments']);
  await p.close();
});

test('diagram: each box is named in full, with its detail, its group and what it connects to', async () => {
  const p = paint(view(diagramNode()));
  await settle();
  assert.equal(box(p, 'api').getAttribute('aria-label'), 'Orders API, Node.js, in Back end. Connects from Web shop (REST), to Orders and with Card payments.');
  assert.equal(box(p, 'buyer').getAttribute('aria-label'), 'Buyer, a person, in People. Connects to Web shop (buys).');
  assert.equal(box(p, 'db').getAttribute('aria-label'), 'Orders, PostgreSQL, where data is kept, in Back end. Connects from Orders API.');
  assert.equal(box(p, 'pay').getAttribute('aria-label'), 'Card payments, outside the system, in Back end. Connects with Orders API.');
  await p.close();
});

test('diagram: a press selects a box, a press on empty space clears it, and the keys move, select and clear', async () => {
  const p = paint(view(diagramNode()));
  await settle();
  box(p, 'api').click();
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'event', key: '/d', name: 'select', payload: { id: 'api' } });
  // Nothing is selected yet in the tree: a press on empty space sends nothing.
  (p.q('.oad-c-diagram-stage') as HTMLElement).click();
  await settle();
  assert.equal(p.session.requests.length, 1);
  // The tree comes back with the selection: the box is marked, a press on empty space clears it.
  p.session.push(view(diagramNode({ selected: 'api' })));
  await settle();
  assert.equal(box(p, 'api').getAttribute('aria-pressed'), 'true');
  assert.ok(box(p, 'api').hasAttribute('data-selected'));
  assert.equal(box(p, 'api').getAttribute('tabindex'), '0', 'the selected box is the one tab stop');
  assert.ok(p.qa('.oad-c-diagram-box').filter((b) => b.getAttribute('tabindex') === '0').length === 1);
  (p.q('.oad-c-diagram-stage') as HTMLElement).click();
  await settle();
  assert.deepEqual(p.session.requests.at(-1), { kind: 'event', key: '/d', name: 'select', payload: { id: null } });
  // Keys: Escape clears, the arrows move focus between boxes, Enter selects the focused one.
  const sent = p.session.requests.length;
  press(p.window, box(p, 'api'), 'Escape');
  await settle();
  assert.equal(p.session.requests.length, sent + 1, 'Escape clears the selection');
  assert.deepEqual(p.session.requests.at(-1)?.payload, { id: null });
  box(p, 'web').focus();
  press(p.window, box(p, 'web'), 'ArrowDown');
  await settle();
  assert.equal(p.root.activeElement(), box(p, 'api'), 'down moves to the nearest box below');
  press(p.window, box(p, 'api'), 'ArrowUp');
  await settle();
  assert.equal(p.root.activeElement(), box(p, 'web'));
  press(p.window, box(p, 'web'), 'End');
  await settle();
  const last = p.root.activeElement() as HTMLElement;
  assert.ok(['db', 'pay'].includes(last.getAttribute('data-id') ?? ''));
  last.click();
  await settle();
  assert.deepEqual(p.session.requests.at(-1)?.payload, { id: last.getAttribute('data-id') });
  // The live region tells what was selected.
  p.session.push(view(diagramNode({ selected: 'web' })));
  await settle();
  assert.ok(p.qa('.oad-c-diagram [aria-live]').some((l) => l.textContent === 'Web shop selected.'));
  await p.close();
});

test('diagram: nothing is sent when the node does not offer select, or is disabled', async () => {
  const p = paint(view(diagramNode({}, { events: [], handled: [] })));
  await settle();
  box(p, 'web').click();
  await settle();
  assert.equal(p.session.requests.length, 0);
  assert.equal(box(p, 'web').getAttribute('aria-disabled'), 'true');
  p.session.push(view(diagramNode({}, { disabled: true })));
  await settle();
  box(p, 'web').click();
  await settle();
  assert.equal(p.session.requests.length, 0);
  await p.close();
});

test('diagram: the selection and highlight keep what they name strong and dim the rest; without either nothing is dimmed', async () => {
  const p = paint(view(diagramNode()));
  await settle();
  const plot = p.q('.oad-c-diagram-plot');
  assert.equal(plot.hasAttribute('data-focus'), false);
  assert.equal(p.qa('[data-strong]').length, 0);
  p.session.push(view(diagramNode({ selected: 'web' })));
  await settle();
  assert.ok(plot.hasAttribute('data-focus'));
  const strong = (): string[] => p.qa('.oad-c-diagram-box[data-strong]').map((b) => b.getAttribute('data-id')!).sort();
  assert.deepEqual(strong(), ['api', 'buyer', 'web'], 'the selected box and the boxes it connects to');
  assert.equal(p.qa('.oad-c-diagram-link[data-strong]').length, 2);
  // Highlight: a box by id, a connection by id, and a connection without one when both its boxes are named.
  p.session.push(view(diagramNode({ highlight: ['api', 'db', 'rest'] })));
  await settle();
  assert.deepEqual(strong(), ['api', 'db']);
  const links = p.qa('.oad-c-diagram-link');
  assert.deepEqual(links.map((l) => l.hasAttribute('data-strong')), [false, true, true, false]);
  assert.deepEqual(p.qa('.oad-c-diagram-tag').map((t) => t.hasAttribute('data-strong')), [false, true]);
  // The elements are kept when only the marking changes, so the change can fade.
  const before = box(p, 'api');
  p.session.push(view(diagramNode({ highlight: [] })));
  await settle();
  assert.equal(box(p, 'api'), before);
  assert.equal(plot.hasAttribute('data-focus'), false);
  await p.close();
});

test('diagram: an empty diagram shows its empty state; data that cannot be drawn is left out; what the presenter left out is said', async () => {
  const p = paint(view(diagramNode({ boxes: [], connections: [] })));
  await settle();
  const fig = p.el('/d');
  assert.equal((fig.querySelector('.oad-c-empty') as HTMLElement).hidden, false);
  assert.equal(fig.querySelector('.oad-c-empty')?.textContent, 'There is nothing in this diagram yet.');
  assert.equal((fig.querySelector('.oad-c-diagram-plot') as HTMLElement).hidden, true);
  assert.equal((fig.querySelector('.oad-c-diagram-list') as HTMLElement).hidden, true);
  // A tree from elsewhere may hold what the presenter would have left out: a repeated id, a line to nowhere, a box without a label.
  p.session.push(view(diagramNode({ groups: [], boxes: [{ id: 'a', label: 'A' }, { id: 'a', label: 'Again' }, { id: 'b' }, { id: 'c', label: 'C', group: 'none' }], connections: [{ from: 'a', to: 'ghost' }, { from: 'a', to: 'c' }, 'nonsense'] })));
  await settle();
  assert.equal((fig.querySelector('.oad-c-empty') as HTMLElement).hidden, true);
  assert.deepEqual(p.qa('.oad-c-diagram-box').map((b) => b.textContent), ['A', 'C']);
  assert.equal(p.qa('.oad-c-diagram-link').length, 1);
  // The presenter drew the first 60 and says how many it left out: the painter says it in its own words, and the node is degraded.
  p.session.push(view(diagramNode({}, { display: { leftOut: { boxes: 6, connections: 2, groups: 0 } }, degraded: ['6 boxes and 2 connections are not shown: a diagram shows at most 60 boxes, 120 connections and 12 groups'] })));
  await settle();
  const note = fig.querySelector('.oad-c-diagram-note') as HTMLElement;
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, '6 boxes and 2 connections are not shown. A diagram shows at most 60 boxes, 120 connections and 12 groups.');
  assert.equal(fig.getAttribute('data-oad-degraded'), '');
  assert.deepEqual(p.mounted.simplified.map((s) => s.label), ['How an order is placed']);
  await p.close();
});

test('diagram: the summary describes the drawing, and help for the keys is given with it', async () => {
  const p = paint(view(diagramNode({ summary: 'Step 2 of 5: the shop calls the API.' })));
  await settle();
  const plot = p.q('.oad-c-diagram-plot');
  const ids = (plot.getAttribute('aria-describedby') ?? '').split(' ');
  const texts = ids.map((id) => p.root.app.querySelector(`[id="${id}"]`)?.textContent);
  assert.deepEqual(texts, ['Step 2 of 5: the shop calls the API.', 'Use the arrow keys to move between boxes, Enter to select one and Escape to clear the selection.']);
  await p.close();
});
