import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, ManualScheduler, code, def, find, findAll, open, state, viewName } from './helpers.ts';

const parent = def({
  uses: { catalogs: { core: CORE }, definitions: { counter: { id: 'com.example.counter', version: '^1.0.0' } } },
  parts: { left: { definition: 'counter' }, right: { definition: 'counter' } },
  state: { showRight: { type: 'boolean', initial: true } },
  actions: { bumpLeft: { description: 'Bump the left counter.', steps: [{ run: 'left.bump' }] } },
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          body: {
            control: 'core:stack',
            children: [
              { part: 'left', view: 'panel', id: 'leftPanel' },
              { part: 'right', view: 'panel', when: 'state.showRight' },
              { control: 'core:text', id: 'sum', props: { value: '=`${parts.left.state.count}+${parts.right.state.count}`' } },
              { control: 'core:button', id: 'hideRight', props: { label: 'Hide right' }, on: { press: { set: 'state.showRight', to: false } } },
              { control: 'core:text', id: 'count', props: { value: 'The parent' } },
            ],
          },
        },
      },
    },
  },
});

test('a part node embeds the exported view of a part, with pointers relative to the part and keys that carry the part path', async () => {
  const { session } = await open(parent);
  const t = session.current();
  const bumps = findAll(t, (n) => n.accessibility.label === 'Bump');
  assert.equal(bumps.length, 2);
  assert.deepEqual(bumps.map((b) => b.part), [['left'], ['right']]);
  assert.deepEqual(
    bumps.map((b) => b.pointer),
    ['/surfaces/visual/views/panel/body/children/1', '/surfaces/visual/views/panel/body/children/1'],
  );
  assert.equal(bumps[0]!.key, '1:/surfaces/visual/views/home/body/children/0|left/surfaces/visual/views/panel/body/children/1');
  assert.notEqual(bumps[0]!.key, bumps[1]!.key);
  assert.equal(find(t, 'sum').props['value'], '0+0');
});

test('events and writes inside an embedded view go to the part\'s own app', async () => {
  const { app, session } = await open(parent);
  const [left, right] = findAll(session.current(), (n) => n.accessibility.label === 'Bump');
  assert.equal(code(await session.event(left!.key, 'press', {})), 'ok');
  assert.equal(code(await session.event(left!.key, 'press', {})), 'ok');
  assert.equal(code(await session.event(right!.key, 'press', {})), 'ok');
  assert.equal(state(app.parts['left']!)['count'], 2);
  assert.equal(state(app.parts['right']!)['count'], 1);
  await session.settled();
  assert.equal(find(session.current(), 'sum').props['value'], '2+1');
  const note = findAll(session.current(), (n) => n.accessibility.label === 'Note')[1]!;
  assert.equal(code(await session.input(note.key, 'value', 'right note')), 'ok');
  assert.equal(state(app.parts['right']!)['note'], 'right note');
  assert.equal(state(app.parts['left']!)['note'], null);
});

test('an embedded view cannot change the app\'s view, and its nodes disappear with the part node', async () => {
  const { session } = await open(parent);
  const leave = findAll(session.current(), (n) => n.accessibility.label === 'Leave')[0]!;
  assert.equal(code(await session.event(leave.key, 'press', {})), 'ok');
  assert.equal(viewName(session.current()), 'home');
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.navigate' && x.message.includes('left')));
  const rightKey = findAll(session.current(), (n) => n.accessibility.label === 'Bump')[1]!.key;
  await session.event(find(session.current(), 'hideRight').key, 'press', {});
  assert.equal(findAll(session.current(), (n) => n.accessibility.label === 'Bump').length, 1);
  assert.equal(code(await session.event(rightKey, 'press', {})), 'action.forbidden', 'the right part\'s nodes are gone');
});

test('a navigate the runtime ignored in an embedded view is reported from the handler\'s own result, not from the runtime\'s log', async () => {
  const { app, session } = await open(parent);
  // The runtime's own diagnostics say nothing: the report comes from what dispatch returned.
  (app.parts['left'] as { diagnostics: () => unknown[] }).diagnostics = () => [];
  const leave = findAll(session.current(), (n) => n.accessibility.label === 'Leave')[0]!;
  assert.equal(code(await session.event(leave.key, 'press', {})), 'ok');
  assert.equal(viewName(session.current()), 'home');
  assert.equal(session.current().diagnostics.filter((x) => x.code === 'view.navigate' && x.message.includes('left')).length, 1);
  // A handler of the same part that does not navigate reports nothing more.
  assert.equal(code(await session.event(findAll(session.current(), (n) => n.accessibility.label === 'Bump')[0]!.key, 'press', {})), 'ok');
  assert.equal(session.current().diagnostics.filter((x) => x.code === 'view.navigate').length, 1);
});

test('a change inside a part, made by anything, updates the embedded view', async () => {
  const scheduler = new ManualScheduler();
  const { app, session } = await open(parent, { schedule: scheduler.schedule });
  assert.equal(code(await app.invoke('bumpLeft', {}, { surface: null })), 'ok');
  await app.settled();
  assert.equal(scheduler.size, 1, 'the part\'s change scheduled a resolve');
  scheduler.flush();
  assert.equal(findAll(session.current(), (n) => n.props['value'] === 'Count 1').length, 1);
});

test('the node that stands for an embedded view carries the part node\'s id; ids inside the part are qualified by the part path', async () => {
  const { session } = await open(parent);
  const t = session.current();
  const left = find(t, 'leftPanel');
  assert.equal(left.pointer, '/surfaces/visual/views/panel/body', 'the root of the embedded view');
  assert.deepEqual(left.part, ['left']);
  assert.equal(left.control, 'org.openappdefinition.core:stack');
  // A part node without an id leaves the root of its view with the part's own id, qualified.
  assert.equal(find(t, 'right.panel').pointer, '/surfaces/visual/views/panel/body');
  assert.deepEqual(find(t, 'left.bump').part, ['left']);
  assert.deepEqual(find(t, 'right.bump').part, ['right']);
  assert.equal(find(t, 'left.count').props['value'], 'Count 0');
  // The parent's own id is not shadowed by the same id inside either part.
  const counts = findAll(t, (n) => n.id === 'count');
  assert.equal(counts.length, 1);
  assert.equal(counts[0]!.props['value'], 'The parent');
  const ids = findAll(t, (n) => n.id !== null).map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, `every id in the tree is unique: ${ids.join(', ')}`);
});
