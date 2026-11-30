/**
 * Items that move between lists: the lists of one view that share a
 * `moveGroup` and handle `move` take items from each other. The presenter
 * tells each list where its items may go, and finds the item a renderer
 * names in the list it comes from, by its key, as that list is now.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listMove, renderText } from '../src/index.ts';
import type { ResolvedSurface, ViewNode } from '../src/index.ts';
import { code, def, find, findAll, open, state } from './helpers.ts';

const Task = { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } }, required: ['id', 'title', 'status'], additionalProperties: false };
const Column = { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'], additionalProperties: false };

const COLUMNS = [
  { id: 'todo', label: 'To do' },
  { id: 'doing', label: 'Doing' },
  { id: 'done', label: 'Done' },
];
const TASKS = [
  { id: 't1', title: 'Write', status: 'todo' },
  { id: 't2', title: 'Test', status: 'todo' },
  { id: 't3', title: 'Ship', status: 'doing' },
];

/** One column of the board for each element of state.columns, as a definition writes it. */
const column = {
  control: 'core:list',
  each: { in: 'state.columns', as: 'col' },
  props: { label: '=col.label', moveGroup: 'tasks', items: '=state.tasks.filter(t, t.status == col.id)' },
  on: { move: { run: 'moveTask', with: { id: '=event.item.id', status: '=col.id' } } },
  slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
};

function board(extra: unknown[] = [], views: Record<string, unknown> = {}) {
  return def({
    types: { Task, Column },
    state: {
      columns: { type: 'Column[]', initial: COLUMNS },
      tasks: { type: 'Task[]', initial: TASKS },
      notes: { type: 'string[]', initial: ['one', 'two'] },
      moved: { type: 'any[]', initial: [] },
    },
    actions: {
      moveTask: {
        description: 'Moves a task to another column.',
        input: { id: { type: 'string', description: 'The task.' }, status: { type: 'string', description: 'The column.' } },
        steps: [{ patch: 'state.tasks', where: 'item.id == input.id', with: { status: '=input.status' } }],
      },
      note: { description: 'Notes what was moved.', input: { item: { type: 'any', description: 'The item.' } }, steps: [{ append: 'state.moved', value: '=input.item' }] },
      addFirst: { description: 'Adds a task at the start.', steps: [{ set: 'state.tasks', to: "=[{id: 't0', title: 'Plan', status: 'todo'}] + state.tasks" }] },
      drop: { description: 'Takes a task away.', input: { id: { type: 'string', description: 'The task.' } }, steps: [{ set: 'state.tasks', to: '=state.tasks.filter(t, t.id != input.id)' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: { title: 'Board', body: { control: 'core:stack', children: [{ control: 'core:grid', props: { columns: 3 }, children: [column] }, ...extra] } },
          ...views,
        },
      },
    },
  });
}

function list(surface: ResolvedSurface, label: string): ViewNode {
  return find(surface, (n) => n.control === 'org.openappdefinition.core:list' && n.accessibility.label === label);
}

function ids(node: ViewNode): string[] {
  return (node.slots['item'] ?? []).map((i) => i.id);
}

/** The id of the item whose text shows `title`, among a list's item instances. */
function itemId(node: ViewNode, title: string): string {
  const at = (node.slots['item'] ?? []).find((i) => i.nodes.some((n) => n.props['value'] === title));
  assert.ok(at !== undefined, `no item ${title}`);
  return at.id;
}

function statusOf(app: { snapshot(): { state: Record<string, unknown> } }, id: string): string | undefined {
  return (state(app as never)['tasks'] as { id: string; status: string }[]).find((t) => t.id === id)?.status;
}

test('each list of a board made with each is told the other lists of its group, by key and label', async () => {
  const { session } = await open(board());
  const s = session.current();
  const [todo, doing, done] = ['To do', 'Doing', 'Done'].map((l) => list(s, l));
  assert.deepEqual(listMove(todo!), { to: [{ list: doing!.key, label: 'Doing', reorderable: false }, { list: done!.key, label: 'Done', reorderable: false }], fixed: [], reorderable: false });
  assert.deepEqual(listMove(doing!)?.to.map((t) => t.label), ['To do', 'Done']);
  assert.deepEqual(listMove(done!)?.to.map((t) => t.label), ['To do', 'Doing']);
  for (const l of [todo!, doing!, done!]) {
    assert.ok(l.events.includes('move') && l.handled.includes('move'));
    assert.equal(l.display !== null && typeof l.display === 'object' && !Array.isArray(l.display) ? l.display['count'] : undefined, ids(l).length);
  }
  assert.deepEqual(ids(todo!), ['"t1"', '"t2"']);
});

test("an item moved onto another list runs that list's handler, which reads that list's names", async () => {
  const { app, session } = await open(board());
  let s = session.current();
  const todo = list(s, 'To do');
  const done = list(s, 'Done');
  assert.equal(code(await session.event(done.key, 'move', { from: todo.key, id: itemId(todo, 'Write') })), 'ok');
  assert.equal(statusOf(app, 't1'), 'done');
  s = session.current();
  assert.deepEqual(ids(list(s, 'Done')), ['"t1"']);
  assert.deepEqual(ids(list(s, 'To do')), ['"t2"']);
  // And back, from the list it went to.
  assert.equal(code(await session.event(list(s, 'Doing').key, 'move', { from: list(s, 'Done').key, id: '"t1"' })), 'ok');
  assert.equal(statusOf(app, 't1'), 'doing');
});

test('the item a handler sees is the element of the list it came from, exactly as the app passed it; an item a renderer sends is ignored', async () => {
  const extra = [
    { control: 'core:list', props: { label: 'Left', moveGroup: 'kept', items: '=state.tasks.filter(t, t.status == "todo")' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: { control: 'core:text', props: { value: '=item.title' } } } },
    { control: 'core:list', props: { label: 'Right', moveGroup: 'kept', items: '=state.tasks.filter(t, t.status == "doing")' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: { control: 'core:text', props: { value: '=item.title' } } } },
  ];
  const { app, session } = await open(board(extra));
  const s = session.current();
  const r = await session.event(list(s, 'Right').key, 'move', { from: list(s, 'Left').key, id: '"t2"', item: { id: 'forged' } });
  assert.equal(code(r), 'ok');
  assert.deepEqual(state(app)['moved'], [{ id: 't2', title: 'Test', status: 'todo' }]);
});

test('a move is refused when a list takes no part, the groups differ, the item is not there, has no key of its own, or both lists are one', async () => {
  const text = (label: string) => ({ control: 'core:text', props: { value: label } });
  const extra = [
    // Two lists of another group.
    { control: 'core:list', props: { label: 'Inbox', moveGroup: 'mail', items: '=state.tasks' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: text('m') } },
    { control: 'core:list', props: { label: 'Archive', moveGroup: 'mail', items: '=[]' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: text('a') } },
    // A list with no group, one with a group but no handler, and one of the group that is disabled.
    { control: 'core:list', props: { label: 'Plain', items: '=state.tasks' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: text('p') } },
    { control: 'core:list', props: { label: 'Unhandled', moveGroup: 'tasks', items: '=state.tasks' }, slots: { item: text('u') } },
    { control: 'core:list', props: { label: 'Off', moveGroup: 'tasks', items: '=state.tasks', disabled: true }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: text('o') } },
    // Two lists of strings, whose items have no key of their own.
    { control: 'core:list', props: { label: 'Words', moveGroup: 'words', items: '=state.notes' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: text('w') } },
    { control: 'core:list', props: { label: 'More words', moveGroup: 'words', items: '=[]' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: text('w') } },
  ];
  const { app, session } = await open(board(extra));
  const s = session.current();
  const key = (label: string): string => list(s, label).key;
  const todo = key('To do');
  const done = key('Done');
  const refused = async (target: string, payload: unknown, expected: string, message: RegExp): Promise<void> => {
    const r = await session.event(target, 'move', payload);
    assert.equal(code(r), expected, JSON.stringify(payload));
    assert.match(r.ok ? '' : r.error.message, message);
  };
  // A list that does not take part does not offer move at all.
  for (const label of ['Plain', 'Unhandled']) {
    assert.equal(list(s, label).events.includes('move'), false, label);
    assert.equal(listMove(list(s, label)), null, label);
    await refused(key(label), { from: todo, id: '"t1"' }, 'action.forbidden', /has no such event/);
  }
  // A disabled list of the group takes no part: it is not offered, and it gives nothing.
  assert.equal(listMove(list(s, 'Off')), null);
  assert.equal(listMove(list(s, 'To do'))!.to.some((t) => t.label === 'Off'), false);
  await refused(key('Off'), { from: todo, id: '"t1"' }, 'action.forbidden', /disabled/);
  await refused(done, { from: key('Off'), id: '"t1"' }, 'action.forbidden', /does not give items to other lists/);
  await refused(done, { from: key('Plain'), id: '"t1"' }, 'action.forbidden', /does not give items to other lists/);
  await refused(done, { from: '/no/such/list', id: '"t1"' }, 'action.forbidden', /does not give items to other lists/);
  // Another group.
  await refused(key('Archive'), { from: todo, id: '"t1"' }, 'action.forbidden', /not of the same move group/);
  // The item is not in the list it comes from, or the list is the one it is in.
  await refused(done, { from: todo, id: '"t3"' }, 'action.invalidInput', /no such item/);
  await refused(done, { from: todo, id: '"nothing"' }, 'action.invalidInput', /no such item/);
  await refused(todo, { from: todo, id: '"t1"' }, 'action.invalidInput', /already in this list/);
  // Items identified by their position are listed as fixed and never move.
  assert.deepEqual(listMove(list(s, 'Words')), { to: [{ list: key('More words'), label: 'More words', reorderable: false }], fixed: ['#0', '#1'], reorderable: false });
  await refused(key('More words'), { from: key('Words'), id: '#0' }, 'action.invalidInput', /no key of its own/);
  // A renderer must name both.
  await refused(done, { from: todo }, 'action.invalidInput', /id/);
  await refused(done, { id: '"t1"' }, 'action.invalidInput', /from/);
  assert.deepEqual(state(app)['moved'], []);
  assert.deepEqual(state(app)['tasks'], TASKS);
});

test('lists of two views shown at once are not on the same view', async () => {
  const other = { title: 'Other', body: { control: 'core:list', props: { label: 'Elsewhere', moveGroup: 'tasks', items: '=state.tasks' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: { control: 'core:text', props: { value: '=item.title' } } } } };
  const { app, session } = await open(board([], { other }));
  assert.equal(code(await session.navigate('other')), 'ok');
  assert.equal(code(await session.setShown(2)), 'ok');
  const s = session.current();
  assert.equal(s.views.length, 2);
  const elsewhere = list(s, 'Elsewhere');
  assert.deepEqual(listMove(elsewhere), { to: [], fixed: [], reorderable: false });
  assert.equal(listMove(list(s, 'To do'))!.to.length, 2);
  const r = await session.event(elsewhere.key, 'move', { from: list(s, 'To do').key, id: '"t1"' });
  assert.equal(code(r), 'action.forbidden');
  assert.match(r.ok ? '' : r.error.message, /not on the same view/);
  assert.deepEqual(state(app)['moved'], []);
});

test('lists inside an open dialog take part among themselves, and the rest of the view takes no part while it is open; a tab not shown and a list left out by when take none', async () => {
  const mover = (label: string, extra: Record<string, unknown> = {}) => ({ control: 'core:list', ...extra, props: { label, moveGroup: 'tasks', items: '=state.tasks' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: { control: 'core:text', props: { value: '=item.title' } } } });
  const extra = [
    { control: 'core:dialog', props: { title: 'Sort', open: '=size(state.moved) == 0' }, children: [mover('In dialog A'), mover('In dialog B')] },
    { control: 'core:tabs', children: [{ control: 'core:group', props: { title: 'Shown' }, children: [mover('Shown tab')] }, { control: 'core:group', props: { title: 'Hidden' }, children: [mover('Hidden tab')] }] },
    mover('Never', { when: 'false' }),
  ];
  const { app, session } = await open(board(extra));
  let s = session.current();
  assert.deepEqual(listMove(list(s, 'In dialog A'))!.to.map((t) => t.label), ['In dialog B']);
  assert.equal(listMove(list(s, 'To do')), null);
  assert.equal(code(await session.event(list(s, 'In dialog B').key, 'move', { from: list(s, 'In dialog A').key, id: '"t1"' })), 'ok');
  assert.equal((state(app)['moved'] as unknown[]).length, 1);
  // The dialog is closed: the board, the shown tab and the lists behind them take part again.
  s = session.current();
  const labels = listMove(list(s, 'To do'))!.to.map((t) => t.label);
  assert.deepEqual(labels, ['Doing', 'Done', 'Shown tab']);
  assert.equal(findAll(s, (n) => n.accessibility.label === 'Hidden tab' || n.accessibility.label === 'Never').length, 0);
});

test('a move that arrives after the tree changed moves the item the person picked, or none', async () => {
  const { app, session } = await open(board());
  const s = session.current();
  const todo = list(s, 'To do');
  const doing = list(s, 'Doing');
  const picked = itemId(todo, 'Test');
  // Another act puts a new task first, so every task of the list is one place further on.
  assert.equal(code(await app.invoke('addFirst', {}, { surface: null })), 'ok');
  assert.equal(code(await session.event(doing.key, 'move', { from: todo.key, id: picked })), 'ok');
  assert.equal(statusOf(app, 't2'), 'doing');
  assert.equal(statusOf(app, 't0'), 'todo');
  assert.equal(statusOf(app, 't1'), 'todo');
  // The task the person picked is taken away before the move arrives: nothing moves.
  const write = itemId(list(session.current(), 'To do'), 'Write');
  assert.equal(code(await app.invoke('drop', { id: 't1' }, { surface: null })), 'ok');
  assert.equal(code(await session.event(doing.key, 'move', { from: todo.key, id: write })), 'action.invalidInput');
  assert.deepEqual((state(app)['tasks'] as { id: string; status: string }[]).map((t) => `${t.id}:${t.status}`), ['t0:todo', 't2:doing', 't3:doing']);
});

test('the text form says where the items of a list can be moved, by the labels of the lists', async () => {
  const { session } = await open(board());
  const text = renderText(session.current());
  assert.match(text, /- list \(list\) "To do" 2 item\(s\) moves items to "Doing", "Done" \[on move\]/);
  assert.match(text, /- list \(list\) "Done" 0 item\(s\) moves items to "To do", "Doing" \[on move\]/);
});

test('a list of the group without a label is named by its position among the lists of its group', async () => {
  const unnamed = { control: 'core:list', each: { in: '[1, 2]', as: 'n' }, props: { moveGroup: 'loose', items: '=state.tasks.filter(t, n == 1)' }, on: { move: { run: 'note', with: { item: '=event.item' } } }, slots: { item: { control: 'core:text', props: { value: '=item.title' } } } };
  const { session } = await open(board([unnamed]));
  const lists = findAll(session.current(), (n) => n.control === 'org.openappdefinition.core:list' && n.props['moveGroup'] === 'loose');
  assert.equal(lists.length, 2);
  assert.deepEqual(listMove(lists[0]!)!.to, [{ list: lists[1]!.key, label: 'List 2', reorderable: false }]);
  assert.deepEqual(listMove(lists[1]!)!.to, [{ list: lists[0]!.key, label: 'List 1', reorderable: false }]);
});
