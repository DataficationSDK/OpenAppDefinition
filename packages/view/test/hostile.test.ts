/**
 * A painter may be less trusted than the host. These tests act as a hostile
 * painter against a local session: every request names a node by key, and
 * anything else it tries is refused without changing state.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualScheduler, code, def, find, flush, nodes, open, state, viewDef } from './helpers.ts';
import { DEFAULT_LIMITS } from '../src/session.ts';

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
  assert.equal(code(await app.invoke('lock', {}, { surface: null })), 'ok');
  await app.settled();
  assert.ok(scheduler.size > 0, 'a resolve is waiting');
  assert.equal(session.current().revision, t.revision, 'the painter still holds the old tree');
  assert.equal(code(await session.input(live, 'value', 'sneaked')), 'action.forbidden');
  assert.equal(code(await session.input(gone, 'value', 5)), 'action.forbidden', 'a node no longer in the tree takes no write');
  assert.equal(code(await session.event(gone, 'change', { value: 5 })), 'action.forbidden', 'nor an event');
  // Then hides it.
  assert.equal(code(await app.invoke('veil', {}, { surface: null })), 'ok');
  await app.settled();
  assert.equal(code(await session.event(live, 'change', { value: 'sneaked' })), 'action.forbidden');
  assert.equal(state(app)['name'], null);
  assert.equal(state(app)['level'], 0);
});

const sections = def({
  state: { n: { type: 'integer', initial: 0 } },
  actions: { careful: { description: 'Needs a confirmation.', confirm: true, steps: [{ set: 'state.n', to: 100 }] } },
  surfaces: {
    visual: {
      start: 'home',
      navigation: [{ view: 'home', label: 'Home' }, { view: 'hidden', label: 'Hidden', when: 'false' }],
      views: {
        home: { body: { control: 'core:stack', children: [{ control: 'core:button', id: 'careful', props: { label: 'Careful' }, on: { press: { run: 'careful' } } }, { control: 'core:button', id: 'deeper', props: { label: 'Deeper' }, on: { press: { navigate: 'item', with: { id: '=`i${state.n}`' } } } }] } },
        hidden: { body: { control: 'core:text', props: { value: 'Not offered' } } },
        item: { input: { id: { type: 'string', description: 'Which.' } }, body: { control: 'core:text', id: 'item', props: { value: '=view.id' } } },
      },
    },
  },
});

test('a painter chooses only offered sections, answers only the waiting question, and asks for 1 to 3 views; anything else changes nothing', async () => {
  const { app, session } = await open(sections);
  for (const view of ['hidden', 'item', 'nope', '', '__proto__', 'constructor', 'x'.repeat(1000), 7, null, {}, ['home']]) {
    assert.equal(code(await session.chooseSection(view as never)), 'action.forbidden', JSON.stringify(view)?.slice(0, 30));
  }
  assert.equal(session.current().depth, 1);
  for (const q of ['q1', '', '__proto__', 'x'.repeat(1000), 1, null, {}]) assert.equal(code(await session.answer(q as never, true)), 'action.forbidden', JSON.stringify(q)?.slice(0, 30));
  for (const count of [0, -1, 4, 1.5, NaN, Infinity, '2', null, [2], {}]) assert.equal(code(await session.setShown(count as never)), 'action.invalidInput', String(count));
  assert.equal(session.current().shown, 1);
  // A question of an event is answered only by its id, only once, and with a boolean.
  const pending = session.event(find(session.current(), 'careful').key, 'press', {});
  for (let i = 0; i < 50 && session.current().questions.length === 0; i++) await flush();
  const id = session.current().questions[0]!.id;
  for (const yes of ['yes', 1, null, {}]) assert.equal(code(await session.answer(id, yes as never)), 'action.invalidInput');
  assert.equal(code(await session.answer(`${id}x`, true)), 'action.forbidden');
  assert.equal(code(await session.chooseSection('home')), 'action.forbidden', 'nothing else happens while a question waits');
  assert.equal(code(await session.answer(id, false)), 'ok');
  assert.equal(code(await pending), 'action.declined');
  assert.equal(state(app)['n'], 0);
});

test('shown views are bounded together: their nodes count against one maxNodes', async () => {
  const many = viewDef(
    { control: 'core:stack', children: [{ control: 'core:text', each: { in: 'state.items' }, props: { value: '=item' } }, { control: 'core:button', id: 'go', props: { label: 'Go' }, on: { press: { navigate: 'home2' } } }] },
    { state: { items: { type: 'string[]', initial: Array.from({ length: 30 }, (_, i) => `t${i}`) } } },
    { home2: { body: { control: 'core:stack', children: [{ control: 'core:text', each: { in: 'state.items' }, props: { value: '=item' } }] } } },
  );
  const { session } = await open(many, { shown: 3, limits: { maxNodes: 40 } });
  assert.equal(code(await session.event(find(session.current(), 'go').key, 'press', {})), 'ok');
  const t = session.current();
  assert.equal(t.views.length, 2);
  assert.ok(nodes(t).length <= 40, `${nodes(t).length} nodes`);
  assert.equal(nodes(t.views[1]!).length, 31, 'the top view is resolved first, so it is shown whole');
  assert.ok(t.diagnostics.some((x) => x.code === 'view.limit'));
});

test('one resolve does bounded work: elements an each looks at and leaves out, and every expression evaluated, count against maxWork', async () => {
  // A nested each whose every element its when leaves out: no node is shown, yet each element costs work.
  const nested = (n: number): unknown => ({
    control: 'core:stack',
    children: [
      {
        control: 'core:stack',
        each: { in: `range(${n})`, as: 'a' },
        children: [{ control: 'core:text', each: { in: `range(${n})`, as: 'b', key: 'b' }, when: 'false', props: { value: 'x' } }],
      },
    ],
  });
  const measure = async (n: number, limits: Record<string, number> = {}): Promise<{ evaluations: number; limited: boolean }> => {
    const { app, session } = await open(viewDef(nested(n)), { limits });
    let evaluations = 0;
    const evaluate = app.tryEvaluate.bind(app);
    const read = app.readBinding.bind(app);
    (app as { tryEvaluate: typeof app.tryEvaluate }).tryEvaluate = (v, s) => {
      evaluations++;
      return evaluate(v, s);
    };
    (app as { readBinding: typeof app.readBinding }).readBinding = (p, c) => {
      evaluations++;
      return read(p, c);
    };
    assert.equal(code(await session.setMode('dark')), 'ok', 'a change of mode resolves again');
    const limited = session.current().diagnostics.some((d) => d.code === 'view.limit');
    await session.dispose();
    return { evaluations, limited };
  };
  // A small view stays well inside the budget and says nothing.
  const small = await measure(10);
  assert.equal(small.limited, false);
  assert.ok(small.evaluations < 300, `${small.evaluations} evaluations`);
  // A tight budget stops the resolve early and says so.
  const tight = await measure(100, { maxWork: 500 });
  assert.equal(tight.limited, true);
  assert.ok(tight.evaluations <= 500 + 40, `${tight.evaluations} evaluations`);
  // 2000 by 2000 elements (four million whens and keys unbounded) stay within the default budget.
  const large = await measure(2000);
  assert.equal(large.limited, true);
  assert.ok(large.evaluations <= DEFAULT_LIMITS.maxWork + 40, `${large.evaluations} evaluations`);
});
