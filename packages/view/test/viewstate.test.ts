/** View state, bindings through selectors, repetition with indexAs, and handler failures shown at the node. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, code, def, find, findAll, open, state, testRegistry, top, viewDef, viewName } from './helpers.ts';
import { renderText } from '../src/index.ts';
import { writableTarget } from '../src/resolver.ts';
import { ViewStateHolder } from '../src/stack.ts';
import type { App } from '@openappdefinition/runtime';

const form = def({
  state: {
    goal: { type: 'number', initial: 500 },
    saved: { type: 'number?' },
    lists: { type: 'any[]', initial: [{ id: 'a', title: 'Alpha', done: false }, { id: 'b', title: 'Beta', done: true }] },
    empty: { type: 'any[]', initial: [] },
    text: { type: 'any', initial: 'not a number' },
  },
  actions: {
    save: { description: 'Save the goal.', input: { amount: { type: 'number', description: 'The amount.' } }, steps: [{ set: 'state.saved', to: '=input.amount' }] },
    strict: { description: 'Refuses.', require: [{ that: 'false', message: 'Not today.' }], steps: [] },
    custom: { description: 'Fails in its own words.', steps: [{ fail: 'goal.tooHigh', message: 'That goal is too high.' }] },
  },
  surfaces: {
    visual: {
      start: 'edit',
      views: {
        edit: {
          title: '=`Goal ${default(view.draft, 0)}`',
          input: { start: { type: 'number', description: 'Where the draft starts.', default: 10 } },
          state: {
            draft: { type: 'number?', initial: '=view.start + state.goal', description: 'The goal being typed.' },
            tags: { type: 'string[]', initial: [], description: 'Picked tags.' },
            broken: { type: 'integer?', initial: '=state.empty[2]', description: 'Starts null: its initial fails.' },
          },
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:numberInput', id: 'draft', props: { label: 'Goal' }, bind: { value: 'view.draft' } },
              { control: 'core:text', id: 'echo', when: 'view.draft != null', props: { value: '=`${view.draft}:${view.start}:${view.broken}`' } },
              { control: 'core:button', id: 'more', props: { label: 'More' }, on: { press: { set: 'view.draft', to: '=default(view.draft, 0) + 1' } } },
              { control: 'core:button', id: 'tag', props: { label: 'Tag' }, on: { press: { append: 'view.tags', value: 'x' } } },
              { control: 'core:button', id: 'badType', props: { label: 'Bad' }, on: { press: { set: 'view.draft', to: '=state.text' } } },
              { control: 'core:button', id: 'save', props: { label: 'Save' }, on: { press: { run: 'save', with: { amount: '=default(view.draft, 0)' } } } },
              { control: 'core:badge', id: 'tagBadge', each: { in: 'view.tags', as: 't', indexAs: 'at' }, props: { label: '=`${at}:${t}`' } },
              { control: 'core:button', id: 'strict', props: { label: 'Strict' }, on: { press: { run: 'strict' } } },
              { control: 'core:button', id: 'custom', props: { label: 'Custom' }, on: { press: { run: 'custom' } } },
              { control: 'core:button', id: 'away', props: { label: 'Away' }, on: { press: { navigate: 'other' } } },
              { control: 'core:toggle', id: 'item', each: { in: 'state.lists', as: 'l', key: 'l.id' }, props: { label: '=l.title' }, bind: { value: 'state.lists[id=l.id].done' } },
              { control: 'core:toggle', id: 'ghost', props: { label: 'Ghost' }, bind: { value: "state.lists[id='zz'].done" } },
            ],
          },
        },
        other: { body: { control: 'core:button', id: 'return', props: { label: 'Return' }, on: { press: { navigate: 'edit' } } } },
      },
    },
  },
});

test('view state: initial evaluated when the view opens (null when it fails), read beside the inputs, written by bind and by handler steps', async () => {
  const { app, session } = await open(form);
  let t = session.current();
  assert.equal(find(t, 'draft').props['value'], 510);
  assert.deepEqual(find(t, 'draft').writable, { value: 'bound' });
  assert.equal(find(t, 'echo').props['value'], '510:10:null');
  assert.equal(top(t).title, 'Goal 510');
  assert.equal(code(await session.input(find(t, 'draft').key, 'value', 42)), 'ok');
  assert.equal(find(session.current(), 'echo').props['value'], '42:10:null');
  assert.equal(code(await session.event(find(session.current(), 'more').key, 'press', {})), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'tag').key, 'press', {})), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'tag').key, 'press', {})), 'ok');
  t = session.current();
  assert.equal(find(t, 'draft').props['value'], 43);
  assert.deepEqual(findAll(t, (n) => n.id === 'tagBadge').map((n) => n.accessibility.label), ['0:x', '1:x'], 'indexAs names the position');
  // The runtime never stores view state: actions get it only through with.
  assert.equal(code(await session.event(find(t, 'save').key, 'press', {})), 'ok');
  assert.equal(state(app)['saved'], 43);
  assert.ok(!('draft' in state(app)));
  assert.ok(!JSON.stringify(app.snapshot()).includes('"tags"'));
});

test('view state is validated against its type: a write that does not conform fails and changes nothing', async () => {
  const { session } = await open(form);
  const bad = find(session.current(), 'badType');
  const r = await session.event(bad.key, 'press', {});
  assert.equal(code(r), 'state.invalidValue');
  assert.equal(find(session.current(), 'draft').props['value'], 510);
  assert.equal(code(await session.input(find(session.current(), 'draft').key, 'value', 'text')), 'action.invalidInput');
});

test('view state lives with its visit: returning finds it as it was left; a view that left the stack opens fresh', async () => {
  const { session } = await open(form);
  assert.equal(code(await session.input(find(session.current(), 'draft').key, 'value', 7)), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'away').key, 'press', {})), 'ok');
  assert.equal(viewName(session.current()), 'other');
  assert.equal(code(await session.back()), 'ok');
  assert.equal(find(session.current(), 'draft').props['value'], 7, 'returning finds the view state as it was left');
  assert.equal(code(await session.event(find(session.current(), 'away').key, 'press', {})), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'return').key, 'press', {})), 'ok');
  assert.equal(session.current().depth, 1, 'navigating to the view on the stack with equal input returns to it');
  assert.equal(find(session.current(), 'draft').props['value'], 7);
});

test('bindings: a row binds to its own element through a selector; a selector that matches nothing shows an empty, disabled control', async () => {
  const { app, session } = await open(form);
  let t = session.current();
  const items = findAll(t, (n) => n.id === 'item');
  assert.deepEqual(items.map((n) => n.props['value']), [false, true]);
  assert.deepEqual(items.map((n) => n.writable), [{ value: 'bound' }, { value: 'bound' }]);
  assert.equal(code(await session.input(items[0]!.key, 'value', true)), 'ok');
  assert.deepEqual((state(app)['lists'] as { done: boolean }[]).map((l) => l.done), [true, true]);
  t = session.current();
  const ghost = find(t, 'ghost');
  assert.equal(ghost.disabled, true);
  assert.ok(!('value' in ghost.props), 'empty: not even the default');
  assert.deepEqual(ghost.writable, {});
  assert.equal(code(await session.input(ghost.key, 'value', true)), 'action.forbidden');
  assert.equal(code(await session.event(ghost.key, 'change', { value: true })), 'action.forbidden');
});

test('a binding is offered for writing only where a binding may write: view state, and stored state that is not shared, derived or sourced', () => {
  const app = {
    definition: {
      state: { mine: { type: 'string' }, ours: { type: 'string', scope: 'shared' }, sum: { type: 'number', derive: '1' }, feed: { type: 'any', source: { call: 'x.y' } } },
      surfaces: { visual: { views: { v: { input: { id: { type: 'string' } }, state: { draft: { type: 'string?' } } } } } },
    },
    initialViewState: () => ({ ok: true, state: { draft: null } }),
  } as unknown as App;
  const holder = ViewStateHolder.open(app, 'v', { id: 'a' });
  const can = (path: string): boolean => writableTarget(app, holder, path);
  assert.equal(can('state.mine'), true);
  assert.equal(can('state.mine.deeper'), true);
  assert.equal(can('state.ours'), false, 'shared state changes only through actions');
  assert.equal(can('state.ours[id=item.id].x'), false);
  assert.equal(can('state.sum'), false);
  assert.equal(can('state.feed'), false);
  assert.equal(can('state.nothing'), false);
  assert.equal(can('view.draft'), true);
  assert.equal(can('view.id'), false, 'a view input is not view state');
  assert.equal(can('env.now'), false);
});

test('a handler failure is shown at the node that raised the event, in the app\'s words or the host\'s, until its next event or a change of view', async () => {
  const { session } = await open(form);
  assert.equal(code(await session.event(find(session.current(), 'strict').key, 'press', {})), 'action.refused');
  let t = session.current();
  assert.deepEqual(find(t, 'strict').error, { code: 'action.refused', message: 'Not today.', by: 'app' });
  assert.equal(code(await session.event(find(t, 'custom').key, 'press', {})), 'goal.tooHigh');
  t = session.current();
  assert.deepEqual(find(t, 'custom').error, { code: 'goal.tooHigh', message: 'That goal is too high.', by: 'app' });
  assert.equal(find(t, 'strict').error?.code, 'action.refused', 'another node\'s failure stays');
  assert.equal(code(await session.event(find(t, 'badType').key, 'press', {})), 'state.invalidValue');
  assert.equal(find(session.current(), 'badType').error?.by, 'host');
  // The outline quotes the words of an error, the app's as the host's.
  assert.match(renderText(session.current()), /\[error \(app's words\): "Not today\."\]/);
  // The node's next event clears its failure.
  assert.equal(code(await session.event(find(session.current(), 'strict').key, 'press', {})), 'action.refused');
  assert.equal(code(await session.event(find(session.current(), 'custom').key, 'press', {})), 'goal.tooHigh');
  assert.equal(code(await session.event(find(session.current(), 'more').key, 'press', {})), 'ok');
  assert.equal(find(session.current(), 'more').error, null);
  // A change of view clears every one.
  assert.equal(code(await session.event(find(session.current(), 'away').key, 'press', {})), 'ok');
  assert.equal(code(await session.back()), 'ok');
  assert.equal(find(session.current(), 'custom').error, null);
  assert.equal(find(session.current(), 'strict').error, null);
});

test('whose words a node error is comes from the runtime, whatever its code', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        // A fail step of the app that uses one of the specification's own codes: still the app's words.
        { control: 'core:button', id: 'own', props: { label: 'Own' }, on: { press: { run: 'empty' } } },
        // A require entry whose message cannot be evaluated: the host's words replace it, under the same code.
        { control: 'core:button', id: 'replaced', props: { label: 'Replaced' }, on: { press: { run: 'odd' } } },
      ],
    },
    {
      actions: {
        empty: { description: 'Fails in its own words.', steps: [{ fail: 'action.failed', message: 'The shelf is empty.' }] },
        odd: { description: 'Refuses with a message that cannot be evaluated.', require: [{ that: 'false', message: "=`${int('none')}`" }], steps: [] },
      },
    },
  );
  const { session } = await open(d);
  assert.equal(code(await session.event(find(session.current(), 'own').key, 'press', {})), 'action.failed');
  assert.deepEqual(find(session.current(), 'own').error, { code: 'action.failed', message: 'The shelf is empty.', by: 'app' });
  assert.equal(code(await session.event(find(session.current(), 'replaced').key, 'press', {})), 'action.refused');
  assert.deepEqual(find(session.current(), 'replaced').error, { code: 'action.refused', message: 'this cannot be done now', by: 'host' });
});

test('a node error whose runtime error says nothing of whose words it is shows as the host\'s', async () => {
  const d = viewDef(
    { control: 'core:button', id: 'own', props: { label: 'Own' }, on: { press: { run: 'high' } } },
    { actions: { high: { description: 'Fails in its own words.', steps: [{ fail: 'goal.tooHigh', message: 'That goal is too high.' }] } } },
  );
  const { app, session } = await open(d);
  // A runtime that leaves `by` out: the words are taken as the host's, never the app's.
  const dispatch = app.dispatch.bind(app);
  (app as { dispatch: App['dispatch'] }).dispatch = async (p, c) => {
    const r = await dispatch(p, c);
    return r.ok ? r : { ...r, error: { code: r.error.code, message: r.error.message } };
  };
  assert.equal(code(await session.event(find(session.current(), 'own').key, 'press', {})), 'goal.tooHigh');
  assert.deepEqual(find(session.current(), 'own').error, { code: 'goal.tooHigh', message: 'That goal is too high.', by: 'host' });
});

test('a form\'s submit failure is shown in the form', async () => {
  const d = viewDef(
    { control: 'core:form', id: 'f', props: { label: 'Goal' }, on: { submit: { run: 'refuse' } }, children: [{ control: 'core:textInput', props: { label: 'Name' } }] },
    { actions: { refuse: { description: 'Refuses.', require: [{ that: 'false', message: 'Closed for the day.' }], steps: [] } } },
  );
  const { session } = await open(d);
  assert.equal(code(await session.event(find(session.current(), 'f').key, 'submit', {})), 'action.refused');
  assert.deepEqual(find(session.current(), 'f').error, { code: 'action.refused', message: 'Closed for the day.', by: 'app' });
});

test('an embedded part view keeps its own view state with the visit, and its navigate does nothing but is reported', async () => {
  const part = def(
    {
      exports: { views: ['panel'] },
      surfaces: {
        visual: {
          start: 'panel',
          views: {
            panel: {
              title: 'Panel',
              state: { count: { type: 'integer', initial: 0, description: 'Presses.' } },
              body: {
                control: 'core:stack',
                children: [
                  { control: 'core:text', id: 'count', props: { value: '=`${view.count}`' } },
                  { control: 'core:button', id: 'inc', props: { label: 'Inc' }, on: { press: { set: 'view.count', to: '=view.count + 1' } } },
                  { control: 'core:button', id: 'leave', props: { label: 'Leave' }, on: { press: { navigate: 'panel' } } },
                ],
              },
            },
          },
        },
      },
    },
    'com.example.panelpart',
  );
  const parent = def({
    uses: { catalogs: { core: CORE }, definitions: { p: { id: 'com.example.panelpart', version: '^1.0.0' } } },
    parts: { a: { definition: 'p' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: { body: { control: 'core:tabs', id: 'tabs', props: { label: 'Tabs' }, children: [{ part: 'a', view: 'panel' }, { control: 'core:text', props: { value: 'Other' } }] } },
          away: { body: { control: 'core:text', props: { value: 'Away' } } },
        },
      },
    },
  });
  const { session } = await open(parent, {}, { registry: testRegistry([part]) });
  let t = session.current();
  assert.deepEqual((t.views[0]!.root!.display as { tabs: { label: string }[] }).tabs.map((x) => x.label), ['Panel', 'Tab 2'], 'a part view\'s title captions its tab');
  assert.equal(code(await session.event(find(t, 'a.inc').key, 'press', {})), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'a.inc').key, 'press', {})), 'ok');
  t = session.current();
  assert.equal(find(t, 'a.count').props['value'], '2');
  assert.equal(code(await session.event(find(t, 'a.leave').key, 'press', {})), 'ok');
  t = session.current();
  assert.equal(viewName(t), 'home');
  assert.ok(t.diagnostics.some((x) => x.code === 'view.navigate' && x.message.includes('part a')));
  assert.equal(find(t, 'a.count').props['value'], '2');
});

test('a binding write the runtime refuses is shown at the node in the host\'s words, until the node\'s next event or write', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:textInput', id: 'code', props: { label: 'Code' }, bind: { value: 'state.code' } },
        { control: 'core:choice', id: 'size', props: { label: 'Size', options: [{ value: 's', label: 'S' }, { value: 'xl', label: 'XL' }] }, bind: { value: 'state.size' } },
      ],
    },
    { state: { code: { type: { type: ['string', 'null'], maxLength: 3 } }, size: { type: { type: ['string', 'null'], maxLength: 1 } } } },
  );
  const { app, session } = await open(d);
  const key = find(session.current(), 'code').key;
  const refused = await session.input(key, 'value', 'toolong');
  assert.equal(code(refused), 'state.invalidValue');
  await session.settled();
  let node = find(session.current(), 'code');
  assert.equal(node.error?.code, 'state.invalidValue');
  assert.equal(node.error?.by, 'host');
  assert.equal(state(app)['code'], null);
  assert.match(renderText(session.current()), /textInput\) "Code" .*\[error \(host's words\): /);
  // The node's next write clears it.
  assert.equal(code(await session.input(key, 'value', 'abc')), 'ok');
  await session.settled();
  node = find(session.current(), 'code');
  assert.equal(node.error, null);
  assert.equal(state(app)['code'], 'abc');
  // A write made by the control's own event is shown the same way.
  assert.equal(code(await session.event(find(session.current(), 'size').key, 'change', { value: 'xl' })), 'state.invalidValue');
  assert.equal(find(session.current(), 'size').error?.by, 'host');
});
