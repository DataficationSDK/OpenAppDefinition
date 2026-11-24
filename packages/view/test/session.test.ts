import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code, def, find, open, state, top, viewDef, viewName } from './helpers.ts';

const views = {
  details: {
    title: '=`Item ${view.id}`',
    input: { id: { type: 'string', description: 'Which item.' }, tab: { type: 'integer', description: 'Which tab.', default: 0 } },
    body: {
      control: 'core:stack',
      children: [
        { control: 'core:text', id: 'which', props: { value: '=`${view.id}/${view.tab}`' } },
        { control: 'core:textInput', id: 'draft', props: { label: 'Draft' } },
        { control: 'core:button', id: 'back', props: { label: 'Back' }, on: { press: { navigate: 'back' } } },
        { control: 'core:button', id: 'deeper', props: { label: 'Deeper' }, on: { press: { navigate: 'details', with: { id: "=view.id + '+'" } } } },
        { control: 'core:button', id: 'home', props: { label: 'Home' }, on: { press: { navigate: 'home' } } },
        { control: 'core:button', id: 'swap', props: { label: 'Swap' }, on: { press: [{ navigate: 'back' }, { navigate: 'details', with: { id: 'swapped' } }] } },
        { control: 'core:button', id: 'again', props: { label: 'Again' }, on: { press: { navigate: 'details', with: { id: '=view.id', tab: '=view.tab' } } } },
      ],
    },
  },
};

const nav = viewDef(
  {
    control: 'core:stack',
    children: [
      { control: 'core:button', id: 'go', props: { label: 'Open' }, on: { press: [{ set: 'state.count', to: '=state.count + 1' }, { navigate: 'details', with: '=state.openWith' }] } },
      { control: 'core:button', id: 'broken', props: { label: 'Open without id' }, on: { press: { navigate: 'details', with: '=state.nothing' } } },
      { control: 'core:button', id: 'failing', props: { label: 'Fail' }, on: { press: [{ navigate: 'details', with: { id: 'never' } }, { run: 'refuse' }] } },
      { control: 'core:button', id: 'replaceHome', props: { label: 'Replace home' }, on: { press: [{ navigate: 'back' }, { navigate: 'details', with: { id: 'root' } }] } },
      { control: 'core:textInput', id: 'homeDraft', props: { label: 'Home draft' } },
    ],
  },
  {
    state: { count: { type: 'integer', initial: 0 }, openWith: { type: 'any', initial: { id: 'a1', extra: 'dropped' } }, nothing: { type: 'any', initial: {} } },
    actions: { refuse: { description: 'Always fails.', steps: [{ fail: 'custom.no', message: 'no' }] } },
  },
  views,
);

const press = async (session: Awaited<ReturnType<typeof open>>['session'], id: string): Promise<string> => code(await session.event(find(top(session.current()), id).key, 'press', {}));

test('navigation: a named view is pushed with its input checked against the view, and back closes the current view', async () => {
  const { app, session } = await open(nav);
  assert.equal(session.current().canGoBack, false);
  assert.equal(session.current().depth, 1);
  assert.equal(await press(session, 'go'), 'ok');
  assert.equal(state(app)['count'], 1);
  let t = session.current();
  assert.equal(viewName(t), 'details');
  assert.equal(top(t).title, 'Item a1');
  assert.equal(find(t, 'which').props['value'], 'a1/0', 'defaults fill missing input');
  assert.ok(t.diagnostics.some((x) => x.code === 'view.navigate' && x.message.includes('input it does not take')), 'unknown input fields are dropped with a diagnostic');
  assert.ok(session.hostDiagnostics().some((x) => x.code === 'view.navigate' && x.detail === 'fields: extra'), 'the host sees which');
  assert.equal(t.canGoBack, true);
  assert.equal(t.depth, 2);
  assert.equal(await press(session, 'deeper'), 'ok');
  assert.equal(find(session.current(), 'which').props['value'], 'a1+/0');
  assert.equal(session.current().depth, 3);
  assert.equal(await press(session, 'back'), 'ok');
  assert.equal(find(session.current(), 'which').props['value'], 'a1/0');
  assert.equal(code(await session.back()), 'ok');
  t = session.current();
  assert.equal(viewName(t), 'home');
  assert.equal(code(await session.back()), 'action.forbidden', 'nothing to go back to');
});

test('a navigate to a view on the stack with equal input returns to it, closes the views above, and finds it as it was left', async () => {
  const { session } = await open(nav);
  assert.equal(code(await session.input(find(session.current(), 'homeDraft').key, 'value', 'kept at home')), 'ok');
  const homeVisit = top(session.current()).visit;
  assert.equal(await press(session, 'go'), 'ok');
  assert.equal(code(await session.input(find(session.current(), 'draft').key, 'value', 'kept in a1')), 'ok');
  assert.equal(await press(session, 'deeper'), 'ok');
  assert.equal(await press(session, 'deeper'), 'ok');
  assert.equal(session.current().depth, 4);
  // Going home returns to the home visit at the bottom instead of pushing a second copy.
  assert.equal(await press(session, 'home'), 'ok');
  let t = session.current();
  assert.equal(t.depth, 1);
  assert.equal(top(t).visit, homeVisit);
  assert.equal(find(t, 'homeDraft').props['value'], 'kept at home', 'what the presenter kept for the visit is still there');
  // A view that left the stack opens fresh when it is pushed again.
  assert.equal(await press(session, 'go'), 'ok');
  assert.equal(find(session.current(), 'draft').props['value'], undefined);
  // Equal input returns: the same visit, nothing pushed.
  const visit = top(session.current()).visit;
  assert.equal(await press(session, 'again'), 'ok');
  t = session.current();
  assert.equal(t.depth, 2);
  assert.equal(top(t).visit, visit);
});

test('back followed by a named navigate replaces the current view, also when it is the only one', async () => {
  const { session } = await open(nav);
  assert.equal(await press(session, 'go'), 'ok');
  assert.equal(await press(session, 'swap'), 'ok');
  let t = session.current();
  assert.equal(t.depth, 2);
  assert.equal(find(t, 'which').props['value'], 'swapped/0');
  assert.equal(code(await session.back()), 'ok');
  assert.equal(viewName(session.current()), 'home');
  assert.equal(await press(session, 'replaceHome'), 'ok');
  t = session.current();
  assert.equal(t.depth, 1, 'the only view is replaced');
  assert.equal(find(t, 'which').props['value'], 'root/0');
  assert.equal(t.canGoBack, false);
});

test('navigation that the view input refuses does not happen, and a failed handler navigates nowhere', async () => {
  const { session } = await open(nav);
  assert.equal(await press(session, 'broken'), 'ok');
  assert.equal(viewName(session.current()), 'home');
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.navigate' && x.message === 'details cannot open: its input does not fit'));
  assert.ok(session.hostDiagnostics().some((x) => x.code === 'view.navigate' && (x.detail ?? '').includes('id is required')));
  assert.equal(await press(session, 'failing'), 'custom.no');
  assert.equal(viewName(session.current()), 'home');
});

test('the navigation stack is bounded, keeps its bottom visit when full, and navigating in a loop cannot grow it', async () => {
  const { session } = await open(nav, { limits: { maxStack: 3 } });
  await press(session, 'go');
  for (let i = 0; i < 5; i++) await press(session, 'deeper');
  assert.equal(session.current().depth, 3);
  // A full stack keeps its bottom visit and drops the oldest one above it, so Back still reaches the start.
  assert.equal(find(top(session.current()), 'which').props['value'], 'a1+++++/0');
  let backs = 0;
  while ((await session.back()).ok) backs++;
  assert.equal(backs, 2);
  assert.equal(viewName(session.current()), 'home', 'the bottom visit stayed');
  // Back and forth between two views with equal input never stacks up.
  const loop = await open(nav);
  for (let i = 0; i < 50; i++) {
    await press(loop.session, 'go');
    await press(loop.session, 'home');
  }
  assert.equal(loop.session.current().depth, 1);
});

test('a session can start at another view with its input', async () => {
  const { session } = await open(nav, { start: { view: 'details', input: { id: 'z9', tab: 2 } } });
  assert.equal(find(session.current(), 'which').props['value'], 'z9/2');
  const bad = await open(nav, { start: { view: 'details', input: { id: 5 } } });
  assert.deepEqual(bad.session.current().views, []);
  assert.ok(bad.session.current().diagnostics.some((x) => x.code === 'view.navigate'));
});

test('subscribe fires after the surface changes, mode changes restyle, and dispose stops everything', async () => {
  const { session } = await open(nav);
  const seen: string[] = [];
  const stop = session.subscribe((v) => seen.push(`${viewName(v)}:${v.design.mode ?? 'base'}`));
  assert.equal(code(await session.setMode('dark')), 'ok');
  assert.equal(session.current().design.mode, 'dark');
  assert.equal(session.current().design.tokens.color['surface'], '#1b1e24');
  assert.equal(code(await session.setMode('Not A Name')), 'action.invalidInput');
  assert.equal(code(await session.setMode(null)), 'ok');
  assert.equal(session.current().design.tokens.color['surface'], '#ffffff');
  stop();
  await press(session, 'go');
  assert.deepEqual(seen, ['home:dark', 'home:base']);
  const key = find(session.current(), 'back').key;
  await session.dispose();
  assert.equal(code(await session.event(key, 'press', {})), 'action.failed');
  assert.equal(code(await session.back()), 'action.failed');
  assert.equal(code(await session.answer('q1', true)), 'action.failed');
});

test('an app with no visual surface gives an empty surface with a diagnostic', async () => {
  const { session } = await open(def({ state: { x: { type: 'integer', initial: 1 } } }));
  assert.deepEqual(session.current().views, []);
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.missing'));
});

test('a session tells its own refusal of a value from the app\'s, also when both give the same code and words', async () => {
  const guarded = viewDef(
    { control: 'core:numberInput', id: 'amount', props: { label: 'Amount', value: '=state.amount', max: 10 }, on: { change: { run: 'guard' } } },
    {
      state: { amount: { type: 'number', initial: 1 } },
      actions: { guard: { description: 'Refuses every value.', steps: [{ fail: 'action.invalidInput', message: 'the value is above 10' }] } },
    },
  );
  const { session } = await open(guarded);
  const key = find(session.current(), 'amount').key;
  const byApp = await session.input(key, 'value', 5);
  assert.deepEqual(byApp, { ok: false, error: { code: 'action.invalidInput', message: 'the value is above 10' } });
  assert.equal(session.refusedHere(byApp), false);
  const own = await session.input(key, 'value', 50);
  assert.deepEqual(own, { ok: false, error: { code: 'action.invalidInput', message: 'the value is above 10' } }, 'the same code and words as the app\'s');
  assert.equal(session.refusedHere(own), true);
  assert.equal(session.refusedHere({ ok: true }), false);
  assert.equal(session.refusedHere(await session.input(key, 'nothing', 1)), true);
});
