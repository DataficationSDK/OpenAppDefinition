/** Main navigation, and more than one view of the navigation stack shown at a time. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code, def, find, findAll, nodes, open, state, top, viewName } from './helpers.ts';
import { renderText } from '../src/index.ts';

const desk = def({
  state: {
    lead: { type: 'boolean', initial: false },
    sectionLabel: { type: 'string', initial: 'Tickets' },
    empty: { type: 'any[]', initial: [] },
    rows: { type: 'any[]', initial: [{ id: 'r1', name: 'One' }, { id: 'r2', name: 'Two' }] },
    pressed: { type: 'string?' },
  },
  actions: { promote: { description: 'Make the person a lead.', steps: [{ set: 'state.lead', to: true }] } },
  surfaces: {
    visual: {
      start: 'tickets',
      navigation: [
        { view: 'tickets', label: '=state.sectionLabel', icon: 'chat' },
        { view: 'overview', label: 'Overview', when: 'state.lead' },
        { view: 'broken', label: 'Broken', when: 'state.empty[5] == 1' },
        { view: 'settings', label: '=state.empty[3]' },
      ],
      views: {
        tickets: {
          title: 'Tickets',
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:textInput', id: 'search', props: { label: 'Search' } },
              { control: 'core:button', id: 'open', each: { in: 'state.rows', as: 'r', key: 'r.id' }, props: { label: '=r.name' }, on: { press: { navigate: 'record', with: { id: '=r.id' } } } },
              { control: 'core:button', id: 'toOverview', props: { label: 'To overview' }, on: { press: { navigate: 'overview' } } },
              { control: 'core:button', id: 'promote', props: { label: 'Promote' }, on: { press: { run: 'promote' } } },
            ],
          },
        },
        record: {
          title: '=`Record ${view.id}`',
          input: { id: { type: 'string', description: 'Which record.' } },
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:text', id: 'which', props: { value: '=view.id' } },
              { control: 'core:textInput', id: 'note', props: { label: 'Note' } },
              { control: 'core:button', id: 'mark', props: { label: 'Mark' }, on: { press: { set: 'state.pressed', to: '=view.id' } } },
              { control: 'core:button', id: 'other', props: { label: 'Other' }, on: { press: { navigate: 'record', with: { id: "=view.id + '+'" } } } },
            ],
          },
        },
        overview: { title: 'Overview', body: { control: 'core:text', id: 'ov', props: { value: 'Overview' } } },
        broken: { body: { control: 'core:text', props: { value: 'Broken' } } },
        settings: { body: { control: 'core:text', id: 'settingsText', props: { value: 'Settings' } } },
      },
    },
  },
});

test('sections: the offered ones in order, with evaluated labels, icons and the current one; a label that fails is the view name, a when that fails is not true', async () => {
  const { app, session } = await open(desk);
  let s = session.current().sections;
  assert.deepEqual(s, [
    { key: 'tickets', view: 'tickets', label: 'Tickets', icon: 'chat', count: null, current: true },
    { key: 'settings', view: 'settings', label: 'settings', icon: null, count: null, current: false },
  ]);
  // Sections follow state as a title does.
  assert.equal(code(await app.invoke('promote', {}, { surface: null })), 'ok');
  await session.settled();
  s = session.current().sections;
  assert.deepEqual(s?.map((x) => x.view), ['tickets', 'overview', 'settings']);
  assert.match(renderText(session.current()), /^sections: \*"Tickets" \(tickets, icon chat\), "Overview" \(overview\), "settings" \(settings\)$/m);
  // An app without navigation has no sections.
  const plain = await open(def({ surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } } }));
  assert.equal(plain.session.current().sections, null);
});

test('choosing a section replaces the stack with its view opened with no input, or returns to it when it is at the bottom; only an offered section can be chosen, but a navigate step opens any view', async () => {
  const { session } = await open(desk);
  assert.equal(code(await session.input(find(session.current(), 'search').key, 'value', 'typed')), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'One').key, 'press', {})), 'ok');
  assert.equal(session.current().depth, 2);
  assert.equal(code(await session.chooseSection('overview')), 'action.forbidden', 'not offered while the person is not a lead');
  assert.equal(code(await session.chooseSection('record')), 'action.forbidden', 'not a section at all');
  assert.equal(code(await session.chooseSection('broken')), 'action.forbidden', 'its when fails');
  assert.equal(code(await session.chooseSection('settings')), 'ok');
  let t = session.current();
  assert.equal(t.depth, 1);
  assert.equal(viewName(t), 'settings');
  assert.deepEqual(t.sections?.map((x) => [x.view, x.current]), [['tickets', false], ['settings', true]]);
  assert.equal(code(await session.chooseSection('tickets')), 'ok');
  t = session.current();
  assert.equal(find(t, 'search').props['value'], undefined, 'the section opens fresh');
  // Choosing the section already at the bottom returns to it: the views above close and its visit stays as it was.
  assert.equal(code(await session.input(find(t, 'search').key, 'value', 'kept')), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'One').key, 'press', {})), 'ok');
  const visit = session.current().views[0]!.visit;
  assert.equal(code(await session.setShown(2)), 'ok');
  const bottomVisit = session.current().views[0]!.visit;
  assert.equal(code(await session.chooseSection('tickets')), 'ok');
  t = session.current();
  assert.equal(t.depth, 1);
  assert.equal(t.views[0]!.visit, bottomVisit, 'the same visit, not a fresh one');
  assert.notEqual(visit, bottomVisit);
  assert.equal(find(t, 'search').props['value'], 'kept');
  // when decides what is offered, never what is allowed.
  assert.equal(code(await session.event(find(t, 'toOverview').key, 'press', {})), 'ok');
  assert.equal(viewName(session.current()), 'overview');
});

test('shown views: the painter asks for up to three; only those are resolved, bottom first, with keys unique across them', async () => {
  const { session } = await open(desk);
  assert.equal(code(await session.setShown(0)), 'action.invalidInput');
  assert.equal(code(await session.setShown(4)), 'action.invalidInput');
  assert.equal(code(await session.setShown(2.5)), 'action.invalidInput');
  assert.equal(code(await session.setShown(2)), 'ok');
  assert.equal(session.current().views.length, 1, 'a stack of one shows one view');
  const searchKey = find(session.current(), 'search').key;
  assert.equal(code(await session.event(find(session.current(), 'One').key, 'press', {})), 'ok');
  assert.equal(code(await session.event(find(top(session.current()), 'other').key, 'press', {})), 'ok');
  let t = session.current();
  assert.equal(t.depth, 3);
  assert.equal(t.shown, 2);
  assert.deepEqual(t.views.map((v) => [v.view, v.position, v.title]), [['record', 1, 'Record r1'], ['record', 2, 'Record r1+']]);
  const keys = nodes(t).map((n) => n.key);
  assert.equal(new Set(keys).size, keys.length, 'the same view twice with different input has distinct keys');
  assert.notEqual(t.views[0]!.visit, t.views[1]!.visit);
  assert.ok(nodes(t.views[1]!).every((n) => n.key.startsWith(`${t.views[1]!.visit}:`)));
  assert.equal(findAll(t, (n) => n.id === 'search').length, 0, 'the bottom view is not shown, so it is not resolved');
  assert.equal(code(await session.input(searchKey, 'value', 'x')), 'action.forbidden', 'a node of a view not shown cannot be used');
  // Three views shown: the whole stack.
  assert.equal(code(await session.setShown(3)), 'ok');
  t = session.current();
  assert.deepEqual(t.views.map((v) => v.view), ['tickets', 'record', 'record']);
  assert.match(renderText(t), /^view tickets "Tickets" \[1 of 3\]$/m);
  assert.match(renderText(t), /^view record "Record r1\+" \[3 of 3\] \[can go back\]$/m);
});

test('a navigate step of a handler in a view below the top first closes the views above it; a handler that does not navigate, a write and a control\'s own behaviour close nothing; back works on the stack', async () => {
  const { app, session } = await open(desk, { shown: 2 });
  assert.equal(code(await session.event(find(session.current(), 'One').key, 'press', {})), 'ok');
  // A write in the lower view keeps the record open.
  assert.equal(code(await session.input(find(session.current(), 'search').key, 'value', 'abc')), 'ok');
  assert.equal(session.current().depth, 2);
  // Opening another record from the list replaces the one that was open.
  assert.equal(code(await session.event(find(session.current(), 'Two').key, 'press', {})), 'ok');
  let t = session.current();
  assert.equal(t.depth, 2);
  assert.deepEqual(t.views.map((v) => v.title), ['Tickets', 'Record r2']);
  assert.equal(find(t, 'search').props['value'], 'abc', 'the lower view kept what it held');
  // A handler of the lower view that does not navigate closes nothing: the record stays open beside the list.
  assert.equal(code(await session.input(find(top(t), 'note').key, 'value', 'half typed')), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'Promote').key, 'press', {})), 'ok');
  assert.equal(state(app)['lead'], true);
  t = session.current();
  assert.equal(t.depth, 2);
  assert.equal(find(top(t), 'note').props['value'], 'half typed', 'the view above keeps what was typed in it');
  // Back is about the stack, not about what is shown.
  assert.equal(code(await session.back()), 'ok');
  assert.equal(session.current().depth, 1);
  assert.equal(code(await session.back()), 'action.forbidden');
  t = session.current();
  assert.deepEqual(t.views.map((v) => v.view), ['tickets']);
});
