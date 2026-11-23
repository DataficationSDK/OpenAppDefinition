/**
 * Asking in advance (core.md section 8.4): `can` and `canSend` answer for
 * the principal acting where they are evaluated, run nothing, ask nothing,
 * and stay cheap when a view asks the same question many times.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentFor, alice, bob, def, loadOk, makeHost, openSession, state } from './helpers.ts';

const NONE = { surface: null } as const;

const notes = () =>
  def({
    state: {
      notes: { type: 'any', scope: 'shared', initial: [{ id: 'n1', owner: 'alice', status: 'draft' }, { id: 'n2', owner: 'bob', status: 'draft' }] },
      big: { type: 'integer[]', scope: 'shared', initial: Array.from({ length: 400 }, (_, i) => i) },
      log: { type: 'any', scope: 'shared', initial: [] },
      mode: { type: 'string', scope: 'shared', initial: 'on' },
    },
    actions: {
      edit: {
        description: 'Edit a note.',
        input: { id: { type: 'string', description: 'i' }, text: { type: 'string', description: 't', default: '' } },
        allow: 'state.notes.exists(n, n.id == input.id && n.owner == user.person.id)',
        require: [{ that: "state.mode == 'on'", message: 'Off.' }],
        confirm: true,
        steps: [{ append: 'state.log', value: '=input.id' }],
      },
      heavy: { description: 'H.', allow: 'size(state.big.filter(x, x >= 0)) > 0', steps: [] },
      check: { description: 'C.', steps: [{ if: "can('edit', { id: 'n1' })", then: [{ append: 'state.log', value: 'can' }], else: [{ append: 'state.log', value: 'cannot' }] }] },
      off: { description: 'O.', steps: [{ set: 'state.mode', to: 'off' }] },
    },
    flows: {
      review: {
        description: 'R.',
        over: { collection: 'state.notes', key: 'id', field: 'status' },
        initial: 'draft',
        states: {
          draft: { on: { submit: [{ to: 'done', if: "item.owner == 'nobody'" }, { to: 'sent', allow: 'user.person.id == item.owner' }] } },
          sent: { on: { submit: { to: 'done' } } },
          done: { final: true },
        },
      },
      lamp: { description: 'L.', initial: 'off', states: { off: { on: { flip: { to: 'on', allow: "'admin' in user.roles" } } }, on: { on: { flip: { to: 'off' } } } } },
    },
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });

test('can answers for the principal acting: input, allow and require, never access, grants or confirmation', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'q');
  const b = await openSession(host, a, bob, { admit: { actions: ['check'] } });
  assert.equal(a.evaluate("=can('edit', { id: 'n1' })"), true);
  assert.equal(a.evaluate("=can('edit', { id: 'n2' })"), false);
  assert.equal(b.evaluate("=can('edit', { id: 'n2' })"), true, 'Bob may edit his own note, though his access does not cover edit');
  assert.equal(a.evaluate("=can('edit', { id: 3 })"), false, 'input that does not conform');
  assert.equal(a.evaluate("=can('edit', { id: 'n1', extra: 1 })"), false, 'unknown field');
  // In a step, for the principal acting there; nothing ran, nobody was asked.
  assert.ok((await a.invoke('check', {}, NONE)).ok);
  assert.ok((await b.invoke('check', {}, NONE)).ok);
  assert.deepEqual(state(a)['log'], ['can', 'cannot']);
  await a.invoke('off', {}, NONE);
  assert.equal(a.evaluate("=can('edit', { id: 'n1' })"), false, 'require no longer holds');
  // An agent acting for Alice is the principal acting in its own evaluations; it may not evaluate, though.
  const ag = await openSession(host, a, agentFor(alice), { via: a });
  assert.equal(ag.tryEvaluate("=can('edit', { id: 'n1' })").ok, false);
});

test('canSend walks the transitions a send would take, with event null and item the element', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'q');
  const b = await openSession(host, a, bob);
  assert.equal(a.evaluate("=canSend('review', 'submit', 'n1')"), true);
  assert.equal(a.evaluate("=canSend('review', 'submit', 'n2')"), false, 'the transition taken has an allow that does not hold');
  assert.equal(b.evaluate("=canSend('review', 'submit', 'n2')"), true);
  assert.equal(a.evaluate("=canSend('review', 'submit', 'n9')"), false, 'no such element');
  assert.equal(a.evaluate("=canSend('lamp', 'flip')"), false, 'Alice holds no admin role');
  assert.equal(a.evaluate("=canSend('review', 'nothing', 'n1')"), false);
});

test('a view asking the same question a thousand times evaluates its guard once per pass', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'q');
  // Each evaluation of `heavy`'s allow costs about 400 units; a thousand would exceed the budget of one expression.
  const r = a.tryEvaluate("=size(range(1000).filter(i, can('heavy')))");
  assert.deepEqual(r, { ok: true, value: 1000 });
  // A thousand rows each asking about their own element stay linear: the collection is indexed once per pass.
  const rows = a.tryEvaluate("=range(1000).filter(i, canSend('review', 'submit', 'n1')).size()");
  assert.deepEqual(rows, { ok: true, value: 1000 });
});

test('an answer kept on a handle is never served for another surface, or after the principal\'s roles changed', async () => {
  const { host } = makeHost();
  const d = def({
    roles: { finance: { description: 'F.' } },
    state: { n: { type: 'integer', scope: 'shared', initial: 0 } },
    actions: {
      onVisual: { description: 'V.', allow: "env.surface == 'visual'", steps: [] },
      approve: { description: 'A.', allow: "contains(user.roles, 'finance')", steps: [] },
    },
    flows: { lamp: { description: 'L.', initial: 'off', states: { off: { on: { flip: { to: 'on', allow: "'finance' in user.roles" } } }, on: { on: { flip: { to: 'off' } } } } } },
    surfaces: { voice: { intents: { v: { examples: ['go'], action: 'onVisual' } } }, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });
  const a = await loadOk(host, d, alice, 'q');
  const b = await openSession(host, a, bob);
  assert.equal(b.evaluate("=can('onVisual')", { surface: 'visual' }), true);
  assert.equal(b.evaluate("=can('onVisual')", { surface: 'voice' }), false);
  assert.equal(b.evaluate("=can('onVisual')"), false, 'no surface');
  assert.equal(b.evaluate("=can('onVisual')", { surface: 'visual' }), true);
  assert.equal(b.evaluate("=can('approve')"), false);
  assert.equal(b.evaluate("=canSend('lamp', 'flip')"), false);
  assert.equal(a.evaluate("=can('approve')"), true, 'the owner holds every declared role');
  host.admit(a.ref, bob, { roles: ['finance'] });
  assert.equal(b.evaluate("=can('approve')"), true, 'after the owner gives Bob finance');
  assert.equal(b.evaluate("=canSend('lamp', 'flip')"), true);
  host.admit(a.ref, bob, {});
  assert.equal(b.evaluate("=can('approve')"), false, 'after it is taken away');
  assert.equal(b.evaluate("=canSend('lamp', 'flip')"), false);
});

test('can and canSend are not given to derive nor to the guards they evaluate, and asking writes no audit record', async () => {
  const { host } = makeHost();
  const bad = [
    { state: { d: { type: 'any', derive: "can('bump')" } } },
    { actions: { g: { description: 'G.', allow: "can('bump')", steps: [] } } },
    { actions: { r: { description: 'R.', require: [{ that: "canSend('lamp', 'flip')", message: 'no' }], steps: [] } } },
    { flows: { lamp: { description: 'L.', initial: 'off', states: { off: { on: { flip: { to: 'on', if: "canSend('lamp', 'flip')" } } }, on: {} } } } },
    { flows: { lamp: { description: 'L.', initial: 'off', states: { off: { on: { flip: { to: 'on', allow: "can('bump')" } } }, on: {} } } } },
  ];
  for (const [i, extra] of bad.entries()) {
    const body: Record<string, unknown> = {
      state: { n: { type: 'integer', scope: 'shared', initial: 0 } },
      actions: { bump: { description: 'B.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } },
      flows: { lamp: { description: 'L.', initial: 'off', states: { off: { on: { flip: { to: 'on' } } }, on: {} } } },
    };
    for (const [k, v] of Object.entries(extra)) body[k] = { ...(body[k] as object), ...v };
    const r = await host.load(def(body), { principal: alice, instance: `bad-${i}` });
    assert.equal(r.ok, false, `case ${i}`);
    assert.ok(!r.ok && r.diagnostics.some((x) => x.code === 'expression.effectNotAllowed'), `case ${i}`);
  }
  const a = await loadOk(host, notes(), alice, 'q');
  const b = await openSession(host, a, bob);
  const before = host.audit.query({}).length;
  for (const app of [a, b]) {
    app.evaluate("=can('edit', { id: 'n1' })");
    app.evaluate("=canSend('review', 'submit', 'n1')");
    app.evaluate("=can('heavy')");
  }
  assert.equal(host.audit.query({}).length, before, 'asking writes nothing to the audit log');
});
