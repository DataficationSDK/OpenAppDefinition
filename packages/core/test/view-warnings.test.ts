// What the check tells a writer about views that pass but read wrong: a
// heading that repeats the view's title, a tab with nothing to name it, and
// the props a control has when an unknown one is set.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, check } from '../src/index.ts';
import type { Diagnostic } from '../src/index.ts';
import { CORE_CATALOG_DIRECTORY } from '../src/node.ts';

type Doc = Record<string, unknown>;

const core = JSON.parse(readFileSync(join(CORE_CATALOG_DIRECTORY, 'core.oadcatalog.json'), 'utf8')) as Doc;
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** A part whose view `titled` has a title and whose view `plain` has none. */
const part: Doc = {
  oad: '0.2', id: 'com.example.notes', version: '1.0.0', meta: { name: 'Notes', description: 'Notes.' },
  uses: { catalogs: { core: CORE } },
  surfaces: { visual: { start: 'titled', views: {
    titled: { title: 'Notes', body: { control: 'core:text', props: { value: 'A note.' } } },
    plain: { body: { control: 'core:text', props: { value: 'A note.' } } },
  } } },
  exports: { views: ['titled', 'plain'] },
};

/** A catalog with a control of fourteen props, more than a message names in full. */
const wide: Doc = {
  oadCatalog: '0.2', id: 'com.example.wide', version: '1.0.0', meta: { name: 'Wide', description: 'Wide.' },
  contracts: {
    panel: {
      kind: 'control', intent: 'A panel with many props.',
      interface: { props: Object.fromEntries(['title', 'subtitle', 'caption', 'footer', 'icon', 'tone', 'size', 'width', 'height', 'border', 'shadow', 'radius', 'padding', 'margin', 'gap', 'align', 'wrap'].map((n) => [n, { type: 'string', required: false }])) },
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'group' },
    },
    bare: {
      kind: 'control', intent: 'A control with no props.', interface: {},
      surfaces: { visual: { support: 'full' }, voice: { support: 'full' } },
      accessibility: { role: 'generic' },
    },
  },
};

const registry = new MemoryRegistry().add(core as never).add(part as never).add(wide as never);

function app(views: Record<string, Doc>, extra: Doc = {}): Doc {
  return {
    oad: '0.2', id: 'com.example.app', version: '1.0.0', meta: { name: 'App', description: 'An app.' },
    uses: { catalogs: { core: CORE, wide: { id: 'com.example.wide', version: '^1.0.0' } }, definitions: { notesApp: { id: 'com.example.notes', version: '^1.0.0' } } },
    parts: { notes: { definition: 'notesApp' } },
    state: { name: { type: 'string', initial: 'Ada' } },
    surfaces: { visual: { start: Object.keys(views)[0], views } },
    ...extra,
  };
}

function diagnostics(doc: Doc): Diagnostic[] {
  return check(doc, registry).diagnostics;
}

function found(doc: Doc, code: string): string[] {
  return diagnostics(doc).filter((d) => d.code === code).map((d) => d.pointer);
}

const heading = (value: string): Doc => ({ control: 'core:heading', props: { value } });
const text = (value: string): Doc => ({ control: 'core:text', props: { value } });
const stack = (...children: Doc[]): Doc => ({ control: 'core:stack', children });

// A heading that repeats the view's title

test('a view whose body begins with a heading that says its title is warned about, at the heading', () => {
  const doc = app({
    root: { title: 'Your plants', body: heading('Your plants') },
    spaced: { title: 'Your plants', body: stack(heading('  your PLANTS '), text('Water them.')) },
    nested: { title: 'Your plants', body: stack(stack(heading('Your plants'), text('Water them.')), text('More.')) },
    expression: { title: '=`Hello, ${state.name}`', body: stack(heading('= `Hello, ${state.name}` ')) },
  });
  assert.deepEqual(found(doc, 'view.headingRepeatsTitle'), [
    '/surfaces/visual/views/expression/body/children/0',
    '/surfaces/visual/views/nested/body/children/0/children/0',
    '/surfaces/visual/views/root/body',
    '/surfaces/visual/views/spaced/body/children/0',
  ]);
  const d = diagnostics(doc).find((x) => x.code === 'view.headingRepeatsTitle')!;
  assert.equal(d.severity, 'warning');
  assert.match(d.message, /remove the heading/);
  assert.match(d.message, /already draws the title/);
});

test('a heading that says something else, or is not the first thing drawn, is not warned about', () => {
  const doc = app({
    other: { title: 'Your plants', body: stack(heading('Add a plant'), text('Water them.')) },
    second: { title: 'Your plants', body: stack(text('Water them.'), heading('Your plants')) },
    inGroup: { title: 'Your plants', body: { control: 'core:group', props: { title: 'Plants' }, children: [heading('Your plants')] } },
    untitled: { body: heading('Your plants') },
    literalAndExpression: { title: '=state.name', body: heading('state.name') },
    differentExpressions: { title: '=state.name', body: heading('=upper(state.name)') },
  });
  assert.deepEqual(found(doc, 'view.headingRepeatsTitle'), []);
  assert.deepEqual(diagnostics(doc), []);
});

// A tab with nothing to name it

test('a panel of tabs with nothing to name its tab is warned about, and the message names the fix', () => {
  const doc = app({
    home: {
      title: 'Plant',
      body: {
        control: 'core:tabs',
        children: [
          stack(text('Plain stack.')),
          { control: 'core:group', props: { title: 'Care' }, children: [text('Weekly.')] },
          { control: 'core:group', props: { title: ' ' }, children: [text('Blank title.')] },
          text('A text alone.'),
          { control: 'core:form', props: { label: '=state.name' }, children: [] },
          { part: 'notes', view: 'titled' },
          { part: 'notes', view: 'plain' },
          { control: 'core:group', props: { title: '=state.name' }, each: { in: '[1, 2]', as: 'n' }, children: [text('Repeated.')] },
        ],
      },
    },
  });
  const pointers = found(doc, 'view.tabUnnamed');
  assert.deepEqual(pointers, ['/surfaces/visual/views/home/body/children/0', '/surfaces/visual/views/home/body/children/2', '/surfaces/visual/views/home/body/children/3', '/surfaces/visual/views/home/body/children/6']);
  const d = diagnostics(doc).find((x) => x.code === 'view.tabUnnamed')!;
  assert.equal(d.severity, 'warning');
  assert.match(d.message, /core:group with a title/);
  assert.deepEqual(diagnostics(doc).filter((x) => x.code !== 'view.tabUnnamed'), []);
});

test('children of other containers are not tabs and are not warned about', () => {
  const doc = app({ home: { title: 'Plant', body: stack(stack(text('One.')), { control: 'core:grid', children: [stack(text('Two.'))] }) } });
  assert.deepEqual(diagnostics(doc), []);
});

// An unknown prop

test('an unknown prop is answered with every prop of the control, so a guessed name meets the right one', () => {
  const doc = app({ home: { title: 'Plant', body: { control: 'core:textInput', props: { label: 'Name', placeholder: 'Fern' } } } });
  const d = diagnostics(doc).filter((x) => x.code === 'prop.unknown');
  assert.equal(d.length, 1);
  assert.equal(d[0]!.pointer, '/surfaces/visual/views/home/body/props/placeholder');
  assert.equal(d[0]!.message, 'core:textInput has no prop placeholder; its props are value, label, hint, multiline, kind, required, maxLength, error');
});

test('every core control names its props in full, and a control with more than sixteen names the nearest three by spelling', () => {
  for (const [name, c] of Object.entries(core['contracts'] as Record<string, { kind: string; interface: { props?: Doc } }>)) {
    if (c.kind !== 'control') continue;
    const props = Object.keys(c.interface.props ?? {});
    const doc = app({ home: { title: 'Plant', body: { control: `core:${name}`, props: { zzz: 1 } } } });
    const d = diagnostics(doc).find((x) => x.code === 'prop.unknown');
    assert.ok(d !== undefined, name);
    assert.equal(d.message, `core:${name} has no prop zzz; ${props.length === 0 ? 'it has no props of its own' : `its props are ${props.join(', ')}`}`);
  }
  const many = app({ home: { title: 'Plant', body: { control: 'wide:panel', props: { titel: 'x' } } } });
  assert.equal(diagnostics(many).find((x) => x.code === 'prop.unknown')?.message, 'wide:panel has no prop titel; the nearest by spelling of its 17 props are title, tone, size');
  const none = app({ home: { title: 'Plant', body: { control: 'wide:bare', props: { label: 'x' } } } });
  assert.equal(diagnostics(none).find((x) => x.code === 'prop.unknown')?.message, 'wide:bare has no prop label; it has no props of its own');
});

// Lists whose items move between them

const MOVES = ['prop.moveGroupUnhandled', 'event.moveWithoutGroup', 'prop.moveGroupAlone', 'prop.moveListUnnamed', 'prop.reorderableUnhandled'];

/** A list of the tasks with one status; `group` and `handles` say whether it names a moveGroup and handles move. */
function mover(status: string, options: { label?: string | null; group?: string | null; handles?: boolean; each?: Doc } = {}): Doc {
  const { label = status, group = 'tasks', handles = true, each } = options;
  return {
    control: 'core:list',
    ...(each === undefined ? {} : { each }),
    props: { ...(label === null ? {} : { label }), ...(group === null ? {} : { moveGroup: group }), items: `=state.tasks.filter(t, t.status == '${status}')` },
    ...(handles ? { on: { move: { run: 'moveTask', with: { id: '=event.item.id', status } } } } : {}),
    slots: { item: text('=item.title') },
  };
}

function board(views: Record<string, Doc>): Doc {
  return app(views, {
    types: { Task: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } }, required: ['id', 'title', 'status'], additionalProperties: false } },
    state: { name: { type: 'string', initial: 'Ada' }, tasks: { type: 'Task[]', initial: [] }, statuses: { type: 'string[]', initial: ['todo', 'done'] } },
    actions: { moveTask: { description: 'Moves a task.', input: { id: { type: 'string', description: 'The task.' }, status: { type: 'string', description: 'Its status.' } }, steps: [{ patch: 'state.tasks', where: 'item.id == input.id', with: { status: '=input.status' } }] } },
  });
}

function moveWarnings(doc: Doc): string[] {
  return diagnostics(doc).filter((d) => MOVES.includes(d.code)).map((d) => `${d.code} ${d.pointer}`);
}

test('a board whose lists share a moveGroup, handle move and have labels checks clean, as written by hand or repeated with each', () => {
  const column = { control: 'core:list', each: { in: 'state.statuses', as: 's' }, props: { label: '=s', moveGroup: 'tasks', items: '=state.tasks.filter(t, t.status == s)' }, on: { move: { run: 'moveTask', with: { id: '=event.item.id', status: '=s' } } }, slots: { item: text('=item.title') } };
  const doc = board({
    byHand: { body: stack(mover('todo'), mover('done')) },
    repeated: { body: { control: 'core:grid', props: { columns: 2 }, children: [column] } },
    // A group written as an expression may be any group.
    computed: { body: stack(mover('todo', { group: '=state.name' }), mover('done', { group: 'other' })) },
    // A list drawn once per item of another list is repeated too.
    nested: { body: { control: 'core:list', props: { label: 'Boards', items: '=state.statuses' }, slots: { item: mover('todo') } } },
  });
  assert.deepEqual(diagnostics(doc), []);
});

test('a list that names a moveGroup without handling move, handles move without a moveGroup, is alone in its group, or has no label is warned about', () => {
  const doc = board({
    unhandled: { body: stack(mover('todo'), mover('done', { handles: false })) },
    ungrouped: { body: stack(mover('todo', { group: null, handles: false }), mover('done', { group: null })) },
    alone: { body: stack(mover('todo'), mover('done', { group: 'other' })) },
    unnamed: { body: stack(mover('todo', { label: null }), mover('done', { label: ' ' })) },
    // A list of the same group in another view does not share it.
    elsewhere: { body: mover('todo') },
  });
  assert.deepEqual(moveWarnings(doc).sort(), [
    'event.moveWithoutGroup /surfaces/visual/views/ungrouped/body/children/1/on/move',
    'prop.moveGroupAlone /surfaces/visual/views/alone/body/children/0/props/moveGroup',
    'prop.moveGroupAlone /surfaces/visual/views/alone/body/children/1/props/moveGroup',
    'prop.moveGroupAlone /surfaces/visual/views/elsewhere/body/props/moveGroup',
    'prop.moveGroupUnhandled /surfaces/visual/views/unhandled/body/children/1/props/moveGroup',
    'prop.moveListUnnamed /surfaces/visual/views/unnamed/body/children/0',
    'prop.moveListUnnamed /surfaces/visual/views/unnamed/body/children/1',
  ]);
  for (const d of diagnostics(doc)) assert.equal(d.severity, 'warning', d.code);
  assert.deepEqual(diagnostics(doc).filter((d) => !MOVES.includes(d.code)), []);
  const alone = diagnostics(doc).find((d) => d.code === 'prop.moveGroupAlone')!;
  assert.match(alone.message, /no other list of view alone has the moveGroup "tasks"/);
});

/** A list of the tasks a person puts in order, with the handler that keeps the order the event gives. */
function ordered(status: string, props: Doc = {}, handles = true): Doc {
  return {
    control: 'core:list',
    props: { label: status, reorderable: true, items: `=state.tasks.filter(t, t.status == '${status}')`, ...props },
    ...(handles ? { on: { move: { set: 'state.tasks', to: '=state.tasks.sortBy(t, indexOf(event.order, t.id))' } } } : {}),
    slots: { item: text('=item.title') },
  };
}

test('a reorderable list checks clean alone, and a board whose columns a person orders checks clean with its two-step handler', () => {
  const column = {
    control: 'core:list',
    each: { in: 'state.statuses', as: 's' },
    props: { label: '=s', moveGroup: 'tasks', reorderable: true, items: '=state.tasks.filter(t, t.status == s)' },
    on: { move: [
      { patch: 'state.tasks', where: 'item.id == event.item.id', with: { status: '=s' } },
      { set: 'state.tasks', to: '=state.tasks.sortBy(t, indexOf(event.order, t.id))' },
    ] },
    slots: { item: text('=item.title') },
  };
  const doc = board({
    alone: { body: ordered('todo') },
    computed: { body: ordered('todo', { reorderable: '=state.name != ""' }) },
    // A reorderable list that is the only one of its group moves its items within itself.
    grouped: { body: ordered('todo', { moveGroup: 'tasks' }) },
    repeated: { body: { control: 'core:grid', props: { columns: 2 }, children: [column] } },
  });
  assert.deepEqual(diagnostics(doc), []);
});

test('a reorderable list that does not handle move is warned about; a list that handles move and is not reorderable still needs a moveGroup', () => {
  const doc = board({
    unhandled: { body: ordered('todo', {}, false) },
    computedUnhandled: { body: ordered('todo', { reorderable: '=state.name != ""' }, false) },
    off: { body: ordered('todo', { reorderable: false }) },
    offUnhandled: { body: ordered('todo', { reorderable: false }, false) },
  });
  assert.deepEqual(moveWarnings(doc).sort(), [
    'event.moveWithoutGroup /surfaces/visual/views/off/body/on/move',
    'prop.reorderableUnhandled /surfaces/visual/views/computedUnhandled/body/props/reorderable',
    'prop.reorderableUnhandled /surfaces/visual/views/unhandled/body/props/reorderable',
  ]);
  const without = diagnostics(doc).find((d) => d.code === 'event.moveWithoutGroup')!;
  assert.match(without.message, /names no moveGroup and is not reorderable/);
  assert.deepEqual(diagnostics(doc).filter((d) => !MOVES.includes(d.code)), []);
});
