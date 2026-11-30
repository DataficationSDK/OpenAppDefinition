/**
 * Lists a person puts in order: a `core:list` that is `reorderable` and
 * handles `move` takes part in moving items, with or without a `moveGroup`.
 * A renderer names the place an item takes, and the list it lands in raises
 * `move` with the item, its place and the keys of the list in the new order,
 * which a handler writes back with `sortBy` and `indexOf`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listMove, renderText } from '../src/index.ts';
import type { ResolvedSurface, ViewNode } from '../src/index.ts';
import { code, def, find, open, state } from './helpers.ts';

const Goal = { type: 'object', properties: { id: { type: 'number' }, title: { type: 'string' } }, required: ['title'], additionalProperties: false };
const Task = { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } }, required: ['id', 'title', 'status'], additionalProperties: false };
const Column = { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'], additionalProperties: false };

const GOALS = [
  { id: 1, title: 'A' },
  { id: 2, title: 'B' },
  { id: 3, title: 'C' },
  { id: 4, title: 'D' },
];

const title = () => ({ control: 'core:text', props: { value: '=item.title' } });

/** What every move handler of these tests also does: it notes the event it was given. */
const noteEvent = () => ({ run: 'note', with: { event: '=event' } });

/** A list of goals a person puts in order, written back with the one-line handler. */
const priorities = {
  control: 'core:list',
  props: { label: 'Priorities', items: '=state.goals', reorderable: true },
  on: { move: [{ set: 'state.goals', to: '=state.goals.sortBy(g, indexOf(event.order, g.id))' }, noteEvent()] },
  slots: { item: title() },
};

function app(children: unknown[], goals: unknown[] = GOALS) {
  return def({
    types: { Goal, Task, Column },
    state: {
      goals: { type: 'Goal[]', initial: goals },
      columns: { type: 'Column[]', initial: [{ id: 'todo', label: 'To do' }, { id: 'doing', label: 'Doing' }, { id: 'done', label: 'Done' }] },
      tasks: {
        type: 'Task[]',
        initial: [
          { id: 't1', title: 'Write', status: 'todo' },
          { id: 't2', title: 'Test', status: 'todo' },
          { id: 't3', title: 'Ship', status: 'doing' },
          { id: 't4', title: 'Plan', status: 'todo' },
          { id: 't5', title: 'Tell', status: 'doing' },
        ],
      },
      events: { type: 'any[]', initial: [] },
    },
    actions: {
      note: { description: 'Notes the event of a move.', input: { event: { type: 'any', description: 'The event.' } }, steps: [{ append: 'state.events', value: '=input.event' }] },
      dropFirst: { description: 'Takes the first goal away.', steps: [{ set: 'state.goals', to: '=state.goals.slice(1)' }] },
    },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:stack', children } } } } },
  });
}

function list(surface: ResolvedSurface, label: string): ViewNode {
  return find(surface, (n) => n.control === 'org.openappdefinition.core:list' && n.accessibility.label === label);
}

function titles(node: ViewNode): string[] {
  return (node.slots['item'] ?? []).map((i) => String(i.nodes.find((n) => typeof n.props['value'] === 'string')?.props['value']));
}

function lastEvent(a: Parameters<typeof state>[0]): Record<string, unknown> {
  return (state(a)['events'] as Record<string, unknown>[]).at(-1)!;
}

test('a reorderable list takes part alone: it is told it is reorderable and has no other list to send its items to', async () => {
  const { session } = await open(app([priorities]));
  const l = list(session.current(), 'Priorities');
  assert.deepEqual(listMove(l), { to: [], fixed: [], reorderable: true });
  assert.ok(l.events.includes('move') && l.handled.includes('move'));
  // A reorderable list that does not handle move takes no part.
  const { session: other } = await open(app([{ ...priorities, on: {} }]));
  const plain = list(other.current(), 'Priorities');
  assert.equal(listMove(plain), null);
  assert.equal(plain.events.includes('move'), false);
});

test('a person puts an item of a list at a place; the handler keeps the order the event gives, and keys stay as they are in the items', async () => {
  const { app: a, session } = await open(app([priorities]));
  const move = async (id: string, index: number): Promise<string> => {
    const l = list(session.current(), 'Priorities');
    return code(await session.event(l.key, 'move', { from: l.key, id, index }));
  };
  // A goes to the place after C: among B, C, D, that is place 2.
  assert.equal(await move('1', 2), 'ok');
  assert.deepEqual(titles(list(session.current(), 'Priorities')), ['B', 'C', 'A', 'D']);
  const e = lastEvent(a);
  assert.deepEqual(e['item'], { id: 1, title: 'A' });
  assert.equal(e['index'], 2);
  assert.deepEqual(e['order'], [2, 3, 1, 4]);
  // D to the first place, then B to a place beyond the end, which is the end.
  assert.equal(await move('4', 0), 'ok');
  assert.deepEqual(titles(list(session.current(), 'Priorities')), ['D', 'B', 'C', 'A']);
  assert.equal(await move('2', 99), 'ok');
  assert.deepEqual(titles(list(session.current(), 'Priorities')), ['D', 'C', 'A', 'B']);
  assert.equal(lastEvent(a)['index'], 3);
  assert.deepEqual(state(a)['goals'], [GOALS[3], GOALS[2], GOALS[0], GOALS[1]]);
  // A move that would leave the item where it is raises nothing.
  const before = (state(a)['events'] as unknown[]).length;
  assert.equal(await move('2', 3), 'action.invalidInput');
  assert.equal(await move('2', 50), 'action.invalidInput');
  assert.equal(await move('4', 0), 'action.invalidInput');
  assert.equal((state(a)['events'] as unknown[]).length, before);
});

test('a move onto a reorderable list names a place, and only such a list takes one; a place before the first or between two is refused', async () => {
  const archive = (label: string, reorderable: boolean) => ({
    control: 'core:list',
    props: { label, moveGroup: 'tasks', items: `=state.tasks.filter(t, t.status == '${label.toLowerCase()}')`, reorderable },
    on: { move: [{ patch: 'state.tasks', where: 'item.id == event.item.id', with: { status: label.toLowerCase() } }, noteEvent()] },
    slots: { item: title() },
  });
  const { app: a, session } = await open(app([priorities, archive('Todo', true), archive('Done', false)]));
  const s = session.current();
  const key = (label: string): string => list(s, label).key;
  const refused = async (target: string, payload: unknown, expected: string, message: RegExp): Promise<void> => {
    const r = await session.event(target, 'move', payload);
    assert.equal(code(r), expected, JSON.stringify(payload));
    assert.match(r.ok ? '' : r.error.message, message);
  };
  assert.deepEqual(listMove(list(s, 'Todo')), { to: [{ list: key('Done'), label: 'Done', reorderable: false }], fixed: [], reorderable: true });
  assert.deepEqual(listMove(list(s, 'Done')), { to: [{ list: key('Todo'), label: 'Todo', reorderable: true }], fixed: [], reorderable: false });
  const p = key('Priorities');
  await refused(p, { from: p, id: '1' }, 'action.invalidInput', /names the place/);
  await refused(p, { from: p, id: '1', index: -1 }, 'action.invalidInput', /before the first/);
  await refused(p, { from: p, id: '1', index: 1.5 }, 'action.invalidInput', /index/);
  // A list that is not reorderable takes no place, and does not take an item from itself.
  await refused(key('Done'), { from: key('Todo'), id: '"t1"', index: 0 }, 'action.invalidInput', /not reorderable/);
  await refused(key('Done'), { from: key('Done'), id: '"t1"' }, 'action.invalidInput', /already in this list/);
  // A reorderable list with no group takes items only from itself.
  await refused(p, { from: key('Todo'), id: '"t1"', index: 0 }, 'action.forbidden', /takes items only from itself/);
  // Nor does it give its items to another list.
  await refused(key('Todo'), { from: p, id: '1', index: 0 }, 'action.forbidden', /does not give items to other lists/);
  assert.deepEqual(state(a)['events'], []);
  // A reorderable list's item lands on a list that is not: there it has no place and the list no order.
  assert.equal(code(await session.event(key('Done'), 'move', { from: key('Todo'), id: '"t1"' })), 'ok');
  const e = lastEvent(a);
  assert.equal(e['index'], null);
  assert.equal(e['order'], null);
  // And back, at the place the person chose.
  const t = session.current();
  assert.equal(code(await session.event(list(t, 'Todo').key, 'move', { from: list(t, 'Done').key, id: '"t1"', index: 1 })), 'ok');
  assert.deepEqual(lastEvent(a)['order'], ['t2', 't1', 't4']);
});

test('an item with no key of its own stays where it is, counts in the place, and has null in the order; a repeated key is given as it is', async () => {
  const goals = [{ id: 1, title: 'A' }, { title: 'Note' }, { id: 3, title: 'C' }, { id: 3, title: 'Again' }];
  const noted = { control: 'core:list', props: { label: 'Priorities', items: '=state.goals', reorderable: true }, on: { move: noteEvent() }, slots: { item: title() } };
  const { app: a, session } = await open(app([noted], goals));
  const l = list(session.current(), 'Priorities');
  assert.deepEqual(listMove(l), { to: [], fixed: ['#1', '#3'], reorderable: true });
  assert.equal(code(await session.event(l.key, 'move', { from: l.key, id: '3', index: 0 })), 'ok');
  assert.deepEqual(lastEvent(a)['order'], [3, 1, null, 3]);
  assert.equal(code(await session.event(l.key, 'move', { from: l.key, id: '1', index: 2 })), 'ok');
  assert.deepEqual(lastEvent(a)['order'], [null, 3, 1, 3]);
  assert.equal(code(await session.event(l.key, 'move', { from: l.key, id: '#1', index: 0 })), 'action.invalidInput');
});

test('a move that arrives after the list changed finds the item by its key, and a place beyond the end is the end', async () => {
  const { app: a, session } = await open(app([priorities]));
  const l = list(session.current(), 'Priorities');
  assert.equal(code(await a.invoke('dropFirst', {}, { surface: null })), 'ok');
  // The renderer saw four goals and put B last; there are three now.
  assert.equal(code(await session.event(l.key, 'move', { from: l.key, id: '2', index: 3 })), 'ok');
  assert.deepEqual(titles(list(session.current(), 'Priorities')), ['C', 'D', 'B']);
  assert.equal(lastEvent(a)['index'], 2);
  // The item the person picked is gone: nothing moves.
  assert.equal(code(await session.event(l.key, 'move', { from: l.key, id: '1', index: 0 })), 'action.invalidInput');
});

/** One column of a board a person orders, for each element of state.columns, with the two-step handler. */
const column = {
  control: 'core:list',
  each: { in: 'state.columns', as: 'col' },
  props: { label: '=col.label', moveGroup: 'tasks', reorderable: true, items: '=state.tasks.filter(t, t.status == col.id)' },
  on: {
    move: [
      { patch: 'state.tasks', where: 'item.id == event.item.id', with: { status: '=col.id' } },
      { set: 'state.tasks', to: '=state.tasks.sortBy(t, indexOf(event.order, t.id))' },
    ],
  },
  slots: { item: title() },
};

test('a board whose columns a person orders: a move within a column and a move to another column at a place keep the order of every column', async () => {
  const { app: a, session } = await open(app([{ control: 'core:grid', props: { columns: 3 }, children: [column] }]));
  const columns = (): string[][] => ['To do', 'Doing', 'Done'].map((c) => titles(list(session.current(), c)));
  assert.deepEqual(columns(), [['Write', 'Test', 'Plan'], ['Ship', 'Tell'], []]);
  const s = session.current();
  assert.deepEqual(listMove(list(s, 'To do'))!.to.map((t) => [t.label, t.reorderable]), [['Doing', true], ['Done', true]]);
  // Within To do: Plan to the first place.
  const todo = list(s, 'To do');
  assert.equal(code(await session.event(todo.key, 'move', { from: todo.key, id: '"t4"', index: 0 })), 'ok');
  assert.deepEqual(columns(), [['Plan', 'Write', 'Test'], ['Ship', 'Tell'], []]);
  // To Doing, between Ship and Tell.
  let t = session.current();
  assert.equal(code(await session.event(list(t, 'Doing').key, 'move', { from: list(t, 'To do').key, id: '"t1"', index: 1 })), 'ok');
  assert.deepEqual(columns(), [['Plan', 'Test'], ['Ship', 'Write', 'Tell'], []]);
  // To the empty Done, and within Doing to the end.
  t = session.current();
  assert.equal(code(await session.event(list(t, 'Done').key, 'move', { from: list(t, 'Doing').key, id: '"t3"', index: 0 })), 'ok');
  t = session.current();
  assert.equal(code(await session.event(list(t, 'Doing').key, 'move', { from: list(t, 'Doing').key, id: '"t1"', index: 1 })), 'ok');
  assert.deepEqual(columns(), [['Plan', 'Test'], ['Tell', 'Write'], ['Ship']]);
  assert.deepEqual(
    (state(a)['tasks'] as { id: string; status: string }[]).filter((x) => x.status === 'todo').map((x) => x.id),
    ['t4', 't2'],
  );
});

test('the text form says that a person orders a list, beside the lists its items move to', async () => {
  const { session } = await open(app([priorities, { control: 'core:grid', props: { columns: 3 }, children: [column] }]));
  const text = renderText(session.current());
  assert.match(text, /- list \(list\) "Priorities" 4 item\(s\) ordered by a person \[on move\]/);
  assert.match(text, /- list \(list\) "To do" 3 item\(s\) ordered by a person moves items to "Doing", "Done" \[on move\]/);
});
