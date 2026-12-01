/** Main sections that come from the app's data: repeated sections, sections opened with input, counts and groups. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alice, bob, code, def, find, flush, loadOk, loopback, makeHost, open, viewName } from './helpers.ts';
import { connectSession, createSession, renderText, serveSession } from '../src/index.ts';
import { MAX_OFFERED, NAVIGATION_BUDGET } from '../src/navigation.ts';
import type { LocalSession, ResolvedSurface, Section } from '../src/index.ts';
import type { App } from '@openappdefinition/runtime';

const Channel = { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' }, hidden: { type: 'boolean' } } };
const Message = { type: 'object', required: ['channelId', 'read'], properties: { channelId: { type: 'string' }, read: { type: 'boolean' } } };

function chat(extra: { channels?: unknown[]; navigation?: unknown[]; scope?: string } = {}): unknown {
  return def({
    types: { Channel, Message },
    roles: { lead: { description: 'Leads.' } },
    state: {
      channels: { type: 'Channel[]', initial: extra.channels ?? [{ id: 'c1', name: 'General' }, { id: 'c2', name: 'Random' }], ...(extra.scope === undefined ? {} : { scope: extra.scope }) },
      messages: { type: 'Message[]', initial: [{ channelId: 'c1', read: false }, { channelId: 'c1', read: false }, { channelId: 'c2', read: true }] },
      heading: { type: 'string?', initial: 'Channels' },
      odd: { type: 'any', initial: null },
    },
    actions: {
      addChannel: { description: 'Add a channel.', input: { id: { type: 'string' }, name: { type: 'string' } }, steps: [{ append: 'state.channels', value: { id: '=input.id', name: '=input.name' } }] },
      firstChannel: { description: 'Put a channel first.', input: { id: { type: 'string' }, name: { type: 'string' } }, steps: [{ set: 'state.channels', to: '=[{ id: input.id, name: input.name }] + state.channels' }] },
      renameAll: { description: 'Rename every channel.', steps: [{ set: 'state.channels', to: "=state.channels.map(c, { id: c.id, name: c.name + '!' })" }] },
      removeChannel: { description: 'Remove a channel.', input: { id: { type: 'string' } }, steps: [{ remove: 'state.channels', where: 'item.id == input.id' }] },
      readAll: { description: 'Read every message.', steps: [{ set: 'state.messages', to: "=state.messages.map(m, { channelId: m.channelId, read: true })" }] },
      setOdd: { description: 'Set the odd value.', input: { v: { type: 'any' } }, steps: [{ set: 'state.odd', to: '=input.v' }] },
      setHeading: { description: 'Set the heading.', input: { v: { type: 'string?', required: false } }, steps: [{ set: 'state.heading', to: '=default(input.v, null)' }] },
    },
    surfaces: {
      visual: {
        start: 'activity',
        navigation: extra.navigation ?? [
          { view: 'activity', label: 'Activity', icon: 'bell' },
          { group: '=state.heading', sections: [
            { each: { in: 'state.channels', as: 'c', key: 'c.id' }, view: 'channel', with: { id: '=c.id' }, label: '=c.name', when: '!default(c.hidden, false)', count: '=state.messages.count(m, m.channelId == c.id && !m.read)' },
            { view: 'newChannel', label: 'New channel', icon: 'add' },
          ] },
          { view: 'channel', label: 'General again', with: { id: 'c1' } },
          { group: 'Leads', when: "'lead' in user.roles", sections: [{ view: 'activity', label: 'Lead activity', with: { tab: 'lead' } }] },
        ],
        views: {
          activity: { title: 'Activity', input: { tab: { type: 'string', required: false } }, body: { control: 'core:stack', children: [
            { control: 'core:button', id: 'toC2', props: { label: 'Open Random' }, on: { press: { navigate: 'channel', with: { id: 'c2' } } } },
          ] } },
          channel: { title: '=view.id', input: { id: { type: 'string' } }, body: { control: 'core:stack', children: [
            { control: 'core:textInput', id: 'draft', props: { label: 'Draft' } },
            { control: 'core:button', id: 'deeper', props: { label: 'Deeper' }, on: { press: { navigate: 'members', with: { id: '=view.id' } } } },
          ] } },
          members: { title: '=`Members of ${view.id}`', input: { id: { type: 'string' } }, body: { control: 'core:text', props: { value: 'Members' } } },
          newChannel: { title: 'New channel', body: { control: 'core:text', props: { value: 'Name it' } } },
        },
      },
    },
  });
}

const run = async (app: App, session: LocalSession, action: string, input: Record<string, unknown> = {}): Promise<ResolvedSurface> => {
  const r = await app.invoke(action, input, { surface: null });
  assert.equal(r.ok, true, `${action}: ${JSON.stringify(r)}`);
  await session.settled();
  return session.current();
};
const summary = (s: Section): string => `${s.current ? '*' : ''}${s.label}${s.count === null ? '' : `(${s.count})`}`;
const shown = (t: ResolvedSurface): string[] => (t.sections ?? []).map(summary);

test('resolution: sections in order, one for each element, with labels, counts and inputs; a group under its heading; the mark on the section whose view and input are at the bottom', async () => {
  const { session } = await open(chat());
  const t = session.current();
  assert.deepEqual(t.sections, [
    { key: 'activity', view: 'activity', label: 'Activity', icon: 'bell', count: null, current: true },
    { key: '@1.0["c1"]', view: 'channel', label: 'General', icon: null, count: 2, current: false },
    { key: '@1.0["c2"]', view: 'channel', label: 'Random', icon: null, count: 0, current: false },
    { key: 'newChannel', view: 'newChannel', label: 'New channel', icon: 'add', count: null, current: false },
    { key: '@2', view: 'channel', label: 'General again', icon: null, count: null, current: false },
    { key: '@3.0', view: 'activity', label: 'Lead activity', icon: null, count: null, current: false },
  ]);
  assert.deepEqual(t.navigation, {
    items: [
      { kind: 'section', sections: [0], leftOut: 0 },
      { kind: 'group', heading: 'Channels', items: [{ kind: 'section', sections: [1, 2], leftOut: 0 }, { kind: 'section', sections: [3], leftOut: 0 }] },
      { kind: 'section', sections: [4], leftOut: 0 },
      { kind: 'group', heading: 'Leads', items: [{ kind: 'section', sections: [5], leftOut: 0 }] },
    ],
    leftOut: 0,
  }, 'the owner holds every role, so the leads group is offered');
  assert.match(renderText(t), /^sections: \*"Activity" \(activity, icon bell\), \["Channels": "General" \(channel, count 2\), "Random" \(channel\), "New channel" \(newChannel, icon add\)\], "General again" \(channel\), \["Leads": "Lead activity" \(activity\)\]$/m, 'a group in brackets, so that a section after it is plainly not in it');
});

test('choosing: by key, the section\'s view opens with its input; a section and a navigate step to the same view and input choose and mark the first section that equals it; choosing the open one returns to it', async () => {
  const { session } = await open(chat());
  assert.equal(code(await session.chooseSection('@1.0["c2"]')), 'ok');
  let t = session.current();
  assert.equal(viewName(t), 'channel');
  assert.equal(t.views[0]!.title, 'c2');
  assert.deepEqual(shown(t), ['Activity', 'General(2)', '*Random(0)', 'New channel', 'General again', 'Lead activity']);
  // Two sections open channel c1: the first that equals the bottom of the stack is marked.
  assert.equal(code(await session.chooseSection('@2')), 'ok');
  t = session.current();
  assert.equal(t.views[0]!.title, 'c1');
  assert.deepEqual(shown(t), ['Activity', '*General(2)', 'Random(0)', 'New channel', 'General again', 'Lead activity']);
  // Choosing the section already at the bottom returns to it, closing the views above and keeping its visit.
  assert.equal(code(await session.input(find(t, 'draft').key, 'value', 'kept')), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'deeper').key, 'press', {})), 'ok');
  assert.equal(session.current().depth, 2);
  assert.deepEqual(shown(session.current()), ['Activity', '*General(2)', 'Random(0)', 'New channel', 'General again', 'Lead activity'], 'the mark follows the bottom of the stack');
  assert.equal(code(await session.chooseSection('@1.0["c1"]')), 'ok');
  t = session.current();
  assert.equal(t.depth, 1);
  assert.equal(find(t, 'draft').props['value'], 'kept');
  // A plain section is chosen by its view's name; a navigate step to a section's view and input chooses that section, which is then marked.
  assert.equal(code(await session.chooseSection('activity')), 'ok');
  assert.equal(code(await session.event(find(session.current(), 'toC2').key, 'press', {})), 'ok');
  t = session.current();
  assert.equal(t.depth, 1);
  assert.equal(t.views[0]!.title, 'c2');
  assert.deepEqual(shown(t), ['Activity', 'General(2)', '*Random(0)', 'New channel', 'General again', 'Lead activity']);
});

test('a key that is no longer offered changes nothing; the painter is sent the navigation as it is now', async () => {
  const { app, session } = await open(chat());
  const before = session.current();
  assert.ok(before.sections?.some((s) => s.key === '@1.0["c2"]'));
  // The channel goes while the person's choice is on its way.
  const r = await app.invoke('removeChannel', { id: 'c2' }, { surface: null });
  assert.equal(r.ok, true);
  const seen: ResolvedSurface[] = [];
  session.subscribe((s) => seen.push(s));
  assert.equal(code(await session.chooseSection('@1.0["c2"]')), 'action.forbidden');
  const t = session.current();
  assert.equal(viewName(t), 'activity', 'the stack is as it was');
  assert.equal(t.depth, 1);
  assert.ok(!t.sections?.some((s) => s.key === '@1.0["c2"]'), 'the navigation is current');
  assert.ok(seen.length > 0 && !seen[seen.length - 1]!.sections?.some((s) => s.key === '@1.0["c2"]'), 'the current navigation was sent');
  for (const key of ['', 'channel', '@1.0', '@1.0["c3"]', '@9', 'x'.repeat(600), 7, null]) assert.equal(code(await session.chooseSection(key as never)), 'action.forbidden', String(key).slice(0, 20));
  assert.equal(viewName(session.current()), 'activity');
});

test('a list that changes while the app runs: sections follow it, and an element keeps its key when others come, go or move', async () => {
  const { app, session } = await open(chat());
  assert.equal(code(await session.chooseSection('@1.0["c2"]')), 'ok');
  let t = await run(app, session, 'firstChannel', { id: 'c0', name: 'Zero' });
  assert.deepEqual(t.sections?.map((s) => s.key), ['activity', '@1.0["c0"]', '@1.0["c1"]', '@1.0["c2"]', 'newChannel', '@2', '@3.0']);
  assert.deepEqual(shown(t), ['Activity', 'Zero(0)', 'General(2)', '*Random(0)', 'New channel', 'General again', 'Lead activity'], 'the mark stays on the channel that is open');
  t = await run(app, session, 'renameAll');
  assert.deepEqual(shown(t).slice(1, 4), ['Zero!(0)', 'General!(2)', '*Random!(0)'], 'labels follow the data');
  assert.deepEqual(t.sections?.map((s) => s.key).slice(1, 4), ['@1.0["c0"]', '@1.0["c1"]', '@1.0["c2"]'], 'keys do not change with labels');
  t = await run(app, session, 'readAll');
  assert.deepEqual(t.sections?.map((s) => s.count).slice(1, 4), [0, 0, 0], 'counts follow the data');
  // The open channel is removed: its section goes and nothing is marked, but its view stays open.
  t = await run(app, session, 'removeChannel', { id: 'c2' });
  assert.deepEqual(t.sections?.map((s) => s.key), ['activity', '@1.0["c0"]', '@1.0["c1"]', 'newChannel', '@2', '@3.0']);
  assert.ok(t.sections?.every((s) => !s.current));
  assert.equal(viewName(t), 'channel');
  // A channel added while the app runs can be chosen at once.
  t = await run(app, session, 'addChannel', { id: 'c9', name: 'Nine' });
  assert.equal(code(await session.chooseSection('@1.0["c9"]')), 'ok');
  assert.equal(session.current().views[0]!.title, 'c9');
});

test('scope and failures: each names reach only their section; a label that fails is the view name, a count that is not a whole number is null, a with that fails or does not fit offers nothing, a list that fails offers nothing', async () => {
  const navigation = [
    { view: 'activity', label: 'Activity' },
    { each: { in: 'state.odd' }, view: 'channel', with: { id: '=item' }, label: 'Never' },
    { each: { in: 'state.channels' }, view: 'channel', with: { id: '=item.id' }, label: '=`${index + 1}. ${item.name}`', count: '=state.odd' },
    { each: { in: 'state.channels', as: 'c' }, view: 'channel', with: '=c.name == "Random" ? { id: state.odd } : { id: c.id }', label: '=c.missing.deeper', count: '=size(c.name)' },
    { group: '=state.heading', when: 'state.odd != 1', sections: [{ each: { in: 'state.channels', as: 'c', key: 'c.id' }, view: 'channel', with: { id: '=c.id' }, label: '=c.name', when: 'state.odd == "none"' }] },
  ];
  const { app, session } = await open(chat({ navigation }));
  let t = session.current();
  assert.deepEqual(t.sections?.map((s) => [s.key, s.label, s.count]), [
    ['activity', 'Activity', null],
    ['@2#0', '1. General', null],
    ['@2#1', '2. Random', null],
    ['@3#0', 'channel', 7],
  ], 'without key, elements are told apart by position; Random\'s input does not fit, so it is not offered');
  assert.deepEqual(t.navigation?.items.map((i) => i.kind === 'group' ? `group ${i.heading} (${i.items.length})` : `section ${i.sections.length}`), ['section 1', 'section 2', 'section 1', 'group Channels (0)'], 'a group whose sections offer nothing is still offered with its heading');
  assert.ok(t.diagnostics.some((d) => d.code === 'view.each' && d.pointer === '/surfaces/visual/navigation/1/each/in'), 'a list that is not a list is said');
  t = await run(app, session, 'setOdd', { v: 3 });
  assert.deepEqual(t.sections?.map((s) => s.count).slice(1, 3), [3, 3]);
  for (const v of [-1, 1.5, '4', true, 2 ** 60]) {
    t = await run(app, session, 'setOdd', { v });
    assert.deepEqual(t.sections?.map((s) => s.count).slice(1, 3), [null, null], `count ${JSON.stringify(v)}`);
  }
  t = await run(app, session, 'setOdd', { v: 1 });
  assert.equal(t.navigation?.items.length, 3, 'a group whose when is not true is not offered');
  t = await run(app, session, 'setOdd', { v: 'none' });
  assert.deepEqual(t.sections?.filter((s) => s.key.startsWith('@4')).map((s) => s.key), ['@4.0["c1"]', '@4.0["c2"]']);
  t = await run(app, session, 'setHeading', {});
  const group = t.navigation?.items[3];
  assert.ok(group?.kind === 'group' && group.heading === '', 'a heading that cannot be evaluated is an empty text');
});

test('the bound: at most 200 sections, counted in order; what a repeated section would offer beyond it is left out and counted, with the sections after it', async () => {
  const channels = Array.from({ length: 250 }, (_, i) => ({ id: `c${i}`, name: `Channel ${i}` }));
  const { session } = await open(chat({ channels }));
  const t = session.current();
  assert.equal(t.sections?.length, MAX_OFFERED);
  assert.equal(t.sections?.at(-1)?.key, '@1.0["c198"]');
  const group = t.navigation?.items[1];
  assert.ok(group?.kind === 'group');
  assert.deepEqual(group.items.map((i) => i.leftOut), [51, 1], '51 channels and the New channel section are left out');
  assert.deepEqual(t.navigation?.items[2], { kind: 'section', sections: [], leftOut: 1 });
  assert.deepEqual(t.navigation?.items[3], { kind: 'group', heading: 'Leads', items: [{ kind: 'section', sections: [], leftOut: 1 }] }, 'a group is still offered when its sections are left out');
  assert.equal(t.navigation?.leftOut, 54);
  assert.ok(t.diagnostics.some((d) => d.code === 'view.limit' && /at most 200 sections; 54 more/.test(d.message)));
  assert.match(renderText(t), /, and 54 more$/m);
});

test('the budget: resolving the whole navigation costs at most its budget; once spent, the sections resolved so far are offered and the elements not looked at are counted as left out', async () => {
  const channels = Array.from({ length: 5000 }, (_, i) => ({ id: `c${i}`, name: `Channel ${i}`, hidden: true }));
  const { session } = await open(chat({ channels }));
  const t = session.current();
  const group = t.navigation?.items[1];
  assert.ok(group?.kind === 'group');
  const repeated = group.items[0]!;
  assert.equal(repeated.sections.length, 0, 'every channel is hidden');
  // Each element looked at costs one, and its when one more.
  const looked = 5000 - repeated.leftOut;
  assert.ok(looked > 0 && looked <= NAVIGATION_BUDGET / 2 + 1, `looked at ${looked}`);
  assert.deepEqual(t.sections?.map((s) => s.key), ['activity'], 'the sections after the spent budget are left out too');
  assert.equal(t.navigation?.leftOut, repeated.leftOut + 3);
  assert.ok(t.diagnostics.some((d) => d.code === 'view.limit' && /budget/.test(d.message)));
});

test('a person who may not read what a label reads: each person\'s sections come from what that person reads, and a role decides what is offered', async () => {
  const { host } = makeHost();
  const definition = chat({ scope: 'user', channels: [] });
  const aliceApp = await loadOk(host, definition, alice, 'team');
  host.admit(aliceApp.ref, bob);
  const bobApp = await loadOk(host, definition, bob, 'team');
  await aliceApp.open('visual');
  await bobApp.open('visual');
  const a = createSession(aliceApp);
  const b = createSession(bobApp);
  await a.settled();
  await b.settled();
  assert.equal((await aliceApp.invoke('addChannel', { id: 'mine', name: 'Alice only' }, { surface: null })).ok, true);
  await a.settled();
  await b.settled();
  assert.ok(a.current().sections?.some((s) => s.label === 'Alice only'));
  assert.ok(!b.current().sections?.some((s) => s.label === 'Alice only'), 'Bob reads his own channels, never Alice\'s');
  assert.equal(code(await b.chooseSection('@1.0["mine"]')), 'action.forbidden', 'nor can he choose hers');
  // The owner holds every role; Bob holds none.
  assert.ok(a.current().sections?.some((s) => s.key === '@3.0'), 'the leads group is offered to a lead');
  assert.ok(!b.current().navigation?.items.some((i) => i.kind === 'group' && i.heading === 'Leads'), 'and not to a person without the role');
  assert.equal(code(await b.chooseSection('@3.0')), 'action.forbidden', 'so Bob cannot choose it');
  assert.equal(code(await a.chooseSection('@3.0')), 'ok');
  assert.equal(a.current().views[0]!.view, 'activity');
  assert.deepEqual(a.current().sections?.filter((s) => s.current).map((s) => s.key), ['@3.0'], 'the section opened with tab lead is marked, not the plain one');
  a.dispose();
  b.dispose();
});

test('through the protocol: a painter chooses a section by its key and receives the arrangement', async () => {
  const { session } = await open(chat());
  const wire = loopback();
  serveSession(session, wire.server);
  const client = connectSession(wire.client);
  for (let i = 0; i < 20 && client.current().navigation === null; i++) await flush();
  assert.deepEqual(client.current().navigation, session.current().navigation);
  assert.equal(code(await client.chooseSection('@1.0["c1"]')), 'ok');
  for (let i = 0; i < 20 && client.current().views[0]?.title !== 'c1'; i++) await flush();
  assert.equal(client.current().views[0]?.title, 'c1');
  assert.equal(code(await client.chooseSection('@1.0["gone"]')), 'action.forbidden');
  await client.dispose();
});
