/**
 * A painter may be less trusted than the host. These tests act as a hostile
 * painter against a local session: every request names a node by key, and
 * anything else it tries is refused without changing state.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualScheduler, alice, code, find, open, state, viewDef } from './helpers.ts';

const definition = viewDef(
  {
    control: 'core:stack',
    children: [
      { control: 'core:button', id: 'press', props: { label: 'Press' }, on: { press: { set: 'state.n', to: '=state.n + 1' } } },
      { control: 'core:button', id: 'hidden', props: { label: 'Hidden', hidden: true }, on: { press: { set: 'state.n', to: 1000 } } },
      { control: 'core:button', id: 'disabled', props: { label: 'Disabled', disabled: true }, on: { press: { set: 'state.n', to: 1000 } } },
      {
        control: 'core:group',
        id: 'off',
        props: { title: 'Off', disabled: true },
        children: [{ control: 'core:button', id: 'inner', props: { label: 'Inside a disabled group' }, on: { press: { set: 'state.n', to: 1000 } } }],
      },
      { control: 'core:button', id: 'gone', when: 'state.n < 1', props: { label: 'Gone after one press' }, on: { press: { set: 'state.n', to: 1000 } } },
      { control: 'core:button', id: 'picked', each: { in: 'state.items', as: 'it', key: 'it' }, props: { label: '=it' }, on: { press: { set: 'state.picked', to: '=it' } } },
      { control: 'core:textInput', id: 'name', props: { label: 'Name' }, bind: { value: 'state.name' } },
      { control: 'core:numberInput', id: 'qty', props: { label: 'Quantity' } },
    ],
  },
  {
    state: {
      n: { type: 'integer', initial: 0 },
      items: { type: 'string[]', initial: ['first', 'second'] },
      picked: { type: 'string?' },
      name: { type: 'string?' },
      secret: { type: 'string', initial: 'TOPSECRET', sensitive: true },
    },
  },
);

test('keys: unknown, stale, malformed and oversized keys are refused', async () => {
  const { app, session } = await open(definition);
  const gone = find(session.current(), 'gone').key;
  assert.equal(code(await session.event(find(session.current(), 'press').key, 'press', {})), 'ok');
  assert.equal(code(await session.event(gone, 'press', {})), 'action.forbidden', 'a stale key no longer names a node');
  for (const key of ['nope', '', '/surfaces/visual/views/home/body/children/0/on/press', '/', 'x'.repeat(100000), 7, null, {}, ['a']]) {
    assert.equal(code(await session.event(key as never, 'press', {})), 'action.forbidden', JSON.stringify(key)?.slice(0, 40));
    assert.equal(code(await session.input(key as never, 'value', 'x')), 'action.forbidden');
  }
  assert.equal(state(app)['n'], 1);
});

test('hidden and disabled nodes, and nodes inside a disabled one, take no events', async () => {
  const { app, session } = await open(definition);
  const t = session.current();
  assert.equal(find(t, 'inner').disabled, true, 'disabled passes down to the nodes inside');
  for (const id of ['hidden', 'disabled', 'inner']) assert.equal(code(await session.event(find(t, id).key, 'press', {})), 'action.forbidden', id);
  assert.equal(state(app)['n'], 0);
});

test('events the control does not declare are refused, whatever their name', async () => {
  const { app, session } = await open(definition);
  const key = find(session.current(), 'press').key;
  for (const name of ['click', 'change', 'select', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '', 'press '.repeat(50), 1, null]) {
    assert.equal(code(await session.event(key, name as never, {})), 'action.forbidden', String(name).slice(0, 20));
  }
  assert.equal(state(app)['n'], 0);
});

test('payloads of the wrong shape are refused, and a payload cannot carry locals, pointers, paths or steps', async () => {
  const { app, session } = await open(definition);
  const press = find(session.current(), 'press').key;
  const name = find(session.current(), 'name').key;
  for (const payload of ['x', 1, [1], true, { extra: 1 }, { locals: { it: 'forged' } }, { pointer: '/actions' }, { path: 'state.secret' }, { steps: [{ set: 'state.n', to: 9 }] }, JSON.parse('{"__proto__": {"polluted": true}}')]) {
    assert.equal(code(await session.event(press, 'press', payload)), 'action.invalidInput', JSON.stringify(payload));
  }
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  for (const payload of [{}, { value: 3 }, { value: { a: 1 } }, { value: 'x', locals: {} }]) {
    assert.equal(code(await session.event(name, 'change', payload)), 'action.invalidInput', JSON.stringify(payload));
  }
  assert.equal(state(app)['n'], 0);
  assert.equal(state(app)['name'], null);
});

test('a handler inside each runs with the locals the presenter recorded for that node, never ones a painter supplies', async () => {
  const { app, session } = await open(definition);
  const second = find(session.current(), 'second');
  assert.equal(code(await session.event(second.key, 'press', { it: 'forged' } as never)), 'action.invalidInput');
  assert.equal(code(await session.event(second.key, 'press', {})), 'ok');
  assert.equal(state(app)['picked'], 'second');
});

test('writes: only writable props, only values of their type, only on nodes that can take them', async () => {
  const { app, session } = await open(definition);
  const name = find(session.current(), 'name').key;
  const qty = find(session.current(), 'qty').key;
  for (const prop of ['label', 'hint', 'kind', '__proto__', 'constructor', 'toString', 'valid', '', 1]) {
    assert.equal(code(await session.input(name, prop as never, 'x')), 'action.forbidden', String(prop));
  }
  assert.equal(code(await session.input(find(session.current(), 'press').key, 'label', 'x')), 'action.forbidden');
  assert.equal(code(await session.input(name, 'value', 42)), 'action.invalidInput');
  assert.equal(code(await session.input(name, 'value', { toString: 'x' })), 'action.invalidInput');
  assert.equal(code(await session.input(qty, 'value', 'many')), 'action.invalidInput');
  assert.equal(code(await session.input(qty, 'value', 4)), 'ok');
  assert.equal(find(session.current(), 'qty').props['value'], 4);
  assert.equal(state(app)['name'], null);
  assert.ok(!JSON.stringify(session.current()).includes('TOPSECRET'));
});

test('a flood of requests is bounded: requests past the limit are refused at once and the session keeps working', async () => {
  const { app, session } = await open(definition, { limits: { maxPending: 8 } });
  const key = find(session.current(), 'press').key;
  const results = await Promise.all(Array.from({ length: 200 }, () => session.event(key, 'press', {})));
  const ok = results.filter((r) => r.ok).length;
  assert.equal(ok, 8);
  assert.equal(results.length - ok, 192);
  assert.ok(results.filter((r) => !r.ok).every((r) => code(r) === 'action.forbidden'));
  assert.equal(state(app)['n'], 8);
  assert.equal(code(await session.event(key, 'press', {})), 'ok');
});

test('nodes of a view the person has left cannot be used', async () => {
  const d = viewDef(
    { control: 'core:button', id: 'go', props: { label: 'Go' }, on: { press: { navigate: 'other' } } },
    { state: { n: { type: 'integer', initial: 0 } } },
    { other: { body: { control: 'core:button', id: 'count', props: { label: 'Count' }, on: { press: { set: 'state.n', to: '=state.n + 1' } } } } },
  );
  const { app, session } = await open(d);
  const go = find(session.current(), 'go').key;
  assert.equal(code(await session.event(go, 'press', {})), 'ok');
  assert.equal(code(await session.event(go, 'press', {})), 'action.forbidden');
  assert.equal(code(await session.event(find(session.current(), 'count').key, 'press', {})), 'ok');
  assert.equal(state(app)['n'], 1);
});

test('hidden and disabled inputs cannot be changed by a painter, by event or by write, even just after the app hid or disabled them', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'core:textInput', id: 'hiddenName', props: { label: 'Hidden', hidden: true }, bind: { value: 'state.name' } },
        { control: 'core:textInput', id: 'offName', props: { label: 'Off', disabled: true }, bind: { value: 'state.name' } },
        { control: 'core:group', id: 'offGroup', props: { title: 'Off', disabled: true }, children: [{ control: 'core:choice', id: 'innerPick', props: { label: 'Pick', options: [{ value: 'a', label: 'A' }] } }] },
        { control: 'core:textInput', id: 'live', props: { label: 'Live', disabled: '=state.locked', hidden: '=state.veiled' }, bind: { value: 'state.name' } },
        { control: 'core:slider', id: 'gone', when: '!state.locked', props: { label: 'Gone' }, bind: { value: 'state.level' } },
      ],
    },
    {
      state: { name: { type: 'string?' }, level: { type: 'number', initial: 0 }, locked: { type: 'boolean', initial: false }, veiled: { type: 'boolean', initial: false } },
      actions: {
        lock: { description: 'Lock.', steps: [{ set: 'state.locked', to: true }] },
        veil: { description: 'Veil.', steps: [{ set: 'state.locked', to: false }, { set: 'state.veiled', to: true }] },
      },
    },
  );
  const scheduler = new ManualScheduler();
  const { app, session } = await open(d, { schedule: scheduler.schedule });
  const t = session.current();
  for (const id of ['hiddenName', 'offName', 'innerPick']) {
    const key = find(t, id).key;
    assert.equal(code(await session.input(key, 'value', 'a')), 'action.forbidden', `${id} by write`);
    assert.equal(code(await session.event(key, 'change', { value: 'a' })), 'action.forbidden', `${id} by event`);
  }
  const live = find(t, 'live').key;
  const gone = find(t, 'gone').key;
  // The app disables one input and removes another; the painter has not seen a new tree yet.
  assert.equal(code(await app.invoke('lock', {}, { principal: alice, surface: null })), 'ok');
  await app.settled();
  assert.ok(scheduler.size > 0, 'a resolve is waiting');
  assert.equal(session.current().revision, t.revision, 'the painter still holds the old tree');
  assert.equal(code(await session.input(live, 'value', 'sneaked')), 'action.forbidden');
  assert.equal(code(await session.input(gone, 'value', 5)), 'action.forbidden', 'a node no longer in the tree takes no write');
  assert.equal(code(await session.event(gone, 'change', { value: 5 })), 'action.forbidden', 'nor an event');
  // Then hides it.
  assert.equal(code(await app.invoke('veil', {}, { principal: alice, surface: null })), 'ok');
  await app.settled();
  assert.equal(code(await session.event(live, 'change', { value: 'sneaked' })), 'action.forbidden');
  assert.equal(state(app)['name'], null);
  assert.equal(state(app)['level'], 0);
});
