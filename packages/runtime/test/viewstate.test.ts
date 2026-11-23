/**
 * View state, handlers and bindings (core.md section 12.2), as the presenter
 * uses them through the session handle: the runtime evaluates a view
 * state's `initial`, runs handlers on a copy of the view state and returns
 * it only when they succeed, validates every write, and never stores it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, TEST, agentFor, alice, def, loadOk, makeHost, openSession, state, testRegistry } from './helpers.ts';

const VISUAL = { surface: 'visual' } as const;
const H = (n: number) => `/surfaces/visual/views/form/body/children/${n}/on/press`;
const B = (n: number, prop = 'value') => `/surfaces/visual/views/form/body/children/${n}/bind/${prop}`;

const formApp = () =>
  def({
    state: {
      goal: { type: 'integer', initial: 10 },
      board: { type: 'string[]', scope: 'shared', initial: [] },
      answers: { type: 'any', initial: [{ id: 'q1', note: '' }, { id: 'q2', note: '' }] },
      trail: { type: 'any', initial: [] },
    },
    actions: {
      setGoal: { description: 'S.', input: { amount: { type: 'integer', description: 'a' } }, steps: [{ set: 'state.goal', to: '=input.amount' }, { append: 'state.trail', value: '=[env.surface, env.invocation != null]' }] },
      post: { description: 'P.', steps: [{ append: 'state.board', value: 'x' }] },
    },
    surfaces: {
      visual: {
        start: 'form',
        views: {
          form: {
            input: { who: { type: 'string', description: 'w', required: false }, raw: { type: 'any', description: 'r', required: false } },
            state: {
              draft: { type: 'integer?', initial: '=state.goal * 2', description: 'The goal being typed.' },
              tags: { type: 'string[]', initial: [], description: 'Tags.' },
              greeting: { type: 'string', initial: "=`Hi ${default(view.who, 'you')}`" },
              allowed: { type: 'boolean', initial: "=can('setGoal', { amount: 1 })" },
              broken: { type: 'integer', initial: "=int('not a number')" },
            },
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:button', props: { label: 'Save' }, on: { press: [{ append: 'view.tags', value: 'saved' }, { run: 'setGoal', with: { amount: '=view.draft' } }, { navigate: 'back' }, { navigate: 'form', with: { who: 'again' } }] } },
                { control: 'core:button', props: { label: 'Bad' }, on: { press: [{ append: 'view.tags', value: 'lost' }, { set: 'view.draft', to: '=view.raw' }] } },
                { control: 'core:numberInput', props: { label: 'Draft' }, bind: { value: 'view.draft' } },
                { control: 'core:textInput', props: { label: 'Note' }, each: { in: 'state.answers', as: 'a' }, bind: { value: 'state.answers[id=a.id].note' } },
                { control: 'core:button', props: { label: 'Fail' }, on: { press: [{ append: 'view.tags', value: 'lost' }, { run: 'setGoal', with: { amount: '=view.raw' } }] } },
              ],
            },
          },
        },
      },
    },
  });

test('a view opens with its view state evaluated from its inputs, state, user and env; a failing initial is null', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, formApp(), alice, 'v');
  const r = a.initialViewState('form', { who: 'Ann' });
  assert.deepEqual(r, { ok: true, state: { draft: 20, tags: [], greeting: 'Hi Ann', allowed: true, broken: null } });
  assert.equal(a.initialViewState('nope').ok, false);
  // Nothing of it is stored or becomes a resource.
  assert.equal(Object.hasOwn(a.snapshot().state, 'draft'), false);
});

test('a handler writes view state in its transaction: the result carries it, navigation is told in order, the action never sees view', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, formApp(), alice, 'v');
  const opened = a.initialViewState('form', {});
  assert.ok(opened.ok);
  const nav: unknown[] = [];
  const r = await a.dispatch(H(0), { ...VISUAL, view: {}, viewState: { ...(opened.ok ? opened.state : {}), draft: 33 }, navigate: (t, i) => void nav.push([t, i]) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.ok && r.viewState?.['tags'], ['saved']);
  assert.equal(r.ok && r.viewState?.['draft'], 33);
  assert.deepEqual(r.ok && r.navigations, [{ target: 'back', input: null }, { target: 'form', input: { who: 'again' } }]);
  assert.deepEqual(nav, [['back', null], ['form', { who: 'again' }]]);
  assert.equal(state(a)['goal'], 33);
  // The action ran with the handler's surface and the handler as the outermost invocation.
  assert.deepEqual(state(a)['trail'], [['visual', true]]);
});

test('a value that does not conform to a view state entry fails with state.invalidValue, and a failed handler changes nothing', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, formApp(), alice, 'v');
  const bad = await a.dispatch(H(1), { ...VISUAL, view: { raw: 'text' }, viewState: { draft: 1, tags: [] } });
  assert.equal(!bad.ok && bad.error.code, 'state.invalidValue');
  assert.equal(bad.ok, false);
  const failed = await a.dispatch(H(4), { ...VISUAL, view: { raw: 'x' }, viewState: { draft: 1, tags: [] } });
  assert.equal(failed.ok, false);
  assert.equal(state(a)['goal'], 10);
});

test('a binding writes view state without queueing, and stored state through a selector, validated the same way', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, formApp(), alice, 'v');
  const w = await a.write(B(2), 5, { ...VISUAL, viewState: { draft: 1, tags: ['t'] } });
  assert.deepEqual(w.ok && w.viewState, { draft: 5, tags: ['t'], greeting: null, allowed: null, broken: null });
  const wrong = await a.write(B(2), 'five', { ...VISUAL, viewState: { draft: 1 } });
  assert.equal(!wrong.ok && wrong.error.code, 'state.invalidValue');
  // A row of a repeated list binds to its own element.
  assert.ok((await a.write(B(3), 'second', { ...VISUAL, locals: { a: { id: 'q2' } } })).ok);
  assert.deepEqual(state(a)['answers'], [{ id: 'q1', note: '' }, { id: 'q2', note: 'second' }]);
  assert.deepEqual(a.readBinding(B(3), { ...VISUAL, locals: { a: { id: 'q2' } } }), { ok: true, value: 'second' });
  // A selector that matches nothing shows an empty, disabled control and writes nothing.
  assert.equal(a.readBinding(B(3), { ...VISUAL, locals: { a: { id: 'zz' } } }).ok, false);
  const none = await a.write(B(3), 'x', { ...VISUAL, locals: { a: { id: 'zz' } } });
  assert.equal(!none.ok && none.error.code, 'state.noElement');
});

test('the handler rules hold at run time, and none of this is open to an agent', async () => {
  const { host } = makeHost();
  const d = formApp();
  const a = await loadOk(host, d, alice, 'v');
  // A definition is checked before it loads; the runtime holds the same line for steps changed in memory after.
  const views = (a.definition.surfaces as unknown as { visual: { views: { form: { body: { children: { on: { press: unknown[] } }[] } } } } }).visual.views.form.body.children;
  const press = views[1]!.on.press;
  const kept = [...press];
  const tried: [unknown, string][] = [];
  for (const step of [{ emit: 'x' }, { return: 1 }, { if: 'true', then: [{ call: 'kv.get' }] }, { set: 'state.board', to: ['y'] }, { send: 'go', to: 'f' }]) {
    press.splice(0, press.length, step);
    const r = await a.dispatch(H(1), VISUAL);
    tried.push([Object.keys(step)[0], r.ok ? 'ran' : r.error.code]);
  }
  press.splice(0, press.length, ...kept);
  assert.deepEqual(tried, [['emit', 'action.failed'], ['return', 'action.failed'], ['if', 'action.failed'], ['set', 'state.readonly'], ['send', 'action.failed']]);
  assert.deepEqual(state(a)['board'], []);
  const ag = await openSession(host, a, agentFor(alice), { via: a });
  assert.equal(ag.initialViewState('form').ok, false);
  assert.equal((await ag.dispatch(H(0), { surface: 'visual' })).ok, false);
  assert.equal(ag.readBinding(B(2)).ok, false);
});

test('whose words an error is, on dispatch and write; and a navigate an embedded part view ignored is in the result', async () => {
  const card = def(
    {
      state: { n: { type: 'integer', scope: 'user', initial: 0 } },
      actions: { inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } },
      exports: { actions: ['inc'], views: ['card'] },
      surfaces: {
        visual: {
          start: 'card',
          views: {
            card: {
              body: {
                control: 'core:button',
                props: { label: 'Go' },
                on: { press: [{ run: 'inc' }, { navigate: 'elsewhere' }, { navigate: 'back' }] },
              },
            },
            elsewhere: { body: { control: 'core:text', props: { value: 'There' } } },
          },
        },
      },
    },
    'com.example.card',
  );
  const d = def({
    uses: { catalogs: { core: CORE, t: TEST }, definitions: { card: { id: 'com.example.card', version: '^1.0.0' } } },
    parts: { card: { definition: 'card' } },
    state: { n: { type: 'integer', scope: 'user', initial: 0 } },
    actions: {
      boom: { description: 'B.', steps: [{ fail: 'app.boom', message: 'It broke.' }] },
      closed: { description: 'C.', require: [{ that: 'false', message: 'Closed today.' }], steps: [] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'core:stack',
              children: [
                { part: 'card', view: 'card' },
                { control: 'core:button', props: { label: 'B' }, on: { press: { run: 'boom' } } },
                { control: 'core:button', props: { label: 'C' }, on: { press: { run: 'closed' } } },
                { control: 'core:numberInput', props: { label: 'N' }, bind: { value: 'state.n' } },
              ],
            },
          },
        },
      },
    },
  });
  const { host } = makeHost({ registry: testRegistry([card]) });
  const a = await loadOk(host, d, alice, 'words');
  const press = (i: number) => `/surfaces/visual/views/home/body/children/${i}/on/press`;
  const boom = await a.dispatch(press(1), VISUAL);
  assert.deepEqual(!boom.ok && boom.error, { code: 'app.boom', message: 'It broke.', by: 'app' });
  const closed = await a.dispatch(press(2), VISUAL);
  assert.deepEqual(!closed.ok && closed.error, { code: 'action.refused', message: 'Closed today.', by: 'app' });
  const bad = await a.write('/surfaces/visual/views/home/body/children/3/bind/value', 'many', VISUAL);
  assert.equal(!bad.ok && bad.error.by, 'host');
  const unknown = await a.dispatch('/nope', VISUAL);
  assert.equal(!unknown.ok && unknown.error.by, 'host');
  // The part's handler ran; its navigate steps did nothing, and the result says which.
  const told: string[] = [];
  const r = await a.parts['card']!.dispatch('/surfaces/visual/views/card/body/on/press', { ...VISUAL, navigate: (t) => told.push(t) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.ok && r.navigations, []);
  assert.deepEqual(r.ok && r.ignoredNavigations, [
    { target: 'elsewhere', input: {} },
    { target: 'back', input: null },
  ]);
  assert.deepEqual(told, []);
  assert.equal(state(a.parts['card']!)['n'], 1);
});
