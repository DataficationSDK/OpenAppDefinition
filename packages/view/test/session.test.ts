import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code, def, find, open, state, viewDef } from './helpers.ts';

const views = {
  details: {
    title: '=`Item ${view.id}`',
    input: { id: { type: 'string', description: 'Which item.' }, tab: { type: 'integer', description: 'Which tab.', default: 0 } },
    body: {
      control: 'core:stack',
      children: [
        { control: 'core:text', id: 'which', props: { value: '=`${view.id}/${view.tab}`' } },
        { control: 'core:button', id: 'back', props: { label: 'Back' }, on: { press: { navigate: 'back' } } },
        { control: 'core:button', id: 'deeper', props: { label: 'Deeper' }, on: { press: { navigate: 'details', with: { id: "=view.id + '+'" } } } },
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
      { control: 'core:button', id: 'failing', props: { label: 'Fail' }, on: { press: [{ navigate: 'details', with: { id: 'never' } }, { fail: 'custom.no', message: 'no' }] } },
      { control: 'core:button', id: 'careful', props: { label: 'Careful' }, on: { press: { run: 'careful' } } },
    ],
  },
  {
    state: { count: { type: 'integer', initial: 0 }, openWith: { type: 'any', initial: { id: 'a1', extra: 'dropped' } }, nothing: { type: 'any', initial: {} } },
    actions: { careful: { description: 'Needs a confirmation.', confirm: true, steps: [{ set: 'state.count', to: 100 }] } },
  },
  views,
);

test('navigation: steps arrive through the runtime callback, inputs are checked against the view, and back pops', async () => {
  const { app, session } = await open(nav);
  assert.equal(session.current().canGoBack, false);
  assert.equal(code(await session.event(find(session.current(), 'go').key, 'press', {})), 'ok');
  assert.equal(state(app)['count'], 1);
  let t = session.current();
  assert.equal(t.view, 'details');
  assert.equal(t.title, 'Item a1');
  assert.equal(find(t, 'which').props['value'], 'a1/0', 'defaults fill missing input');
  assert.ok(t.diagnostics.some((x) => x.code === 'view.navigate' && x.message.includes('extra')), 'unknown input fields are dropped with a diagnostic');
  assert.equal(t.canGoBack, true);
  assert.equal(code(await session.event(find(t, 'deeper').key, 'press', {})), 'ok');
  assert.equal(find(session.current(), 'which').props['value'], 'a1+/0');
  assert.equal(code(await session.event(find(session.current(), 'back').key, 'press', {})), 'ok');
  assert.equal(find(session.current(), 'which').props['value'], 'a1/0');
  assert.equal(code(await session.back()), 'ok');
  t = session.current();
  assert.equal(t.view, 'home');
  assert.equal(code(await session.back()), 'action.forbidden', 'nothing to go back to');
});

test('navigation that the view input refuses does not happen, and a failed handler navigates nowhere', async () => {
  const { session } = await open(nav);
  assert.equal(code(await session.event(find(session.current(), 'broken').key, 'press', {})), 'ok');
  assert.equal(session.current().view, 'home');
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.navigate' && x.message.includes('id is required')));
  assert.equal(code(await session.event(find(session.current(), 'failing').key, 'press', {})), 'custom.no');
  assert.equal(session.current().view, 'home');
});

test('a view opened again starts fresh: local view state of the previous instance does not carry over', async () => {
  const d = viewDef(
    { control: 'core:stack', children: [{ control: 'core:textInput', id: 'draft', props: { label: 'Draft' } }, { control: 'core:button', id: 'again', props: { label: 'Again' }, on: { press: { navigate: 'home' } } }] },
  );
  const { session } = await open(d);
  assert.equal(code(await session.input(find(session.current(), 'draft').key, 'value', 'typed')), 'ok');
  assert.equal(find(session.current(), 'draft').props['value'], 'typed');
  assert.equal(code(await session.event(find(session.current(), 'again').key, 'press', {})), 'ok');
  assert.equal(find(session.current(), 'draft').props['value'], undefined);
  assert.equal(code(await session.back()), 'ok');
  assert.equal(find(session.current(), 'draft').props['value'], undefined, 'going back is a fresh instance too');
});

test('the navigation stack is bounded', async () => {
  const { session } = await open(nav, { limits: { maxStack: 3 } });
  await session.event(find(session.current(), 'go').key, 'press', {});
  for (let i = 0; i < 5; i++) await session.event(find(session.current(), 'deeper').key, 'press', {});
  let backs = 0;
  while ((await session.back()).ok) backs++;
  assert.equal(backs, 2);
});

test('a session can start at another view with its input', async () => {
  const { session } = await open(nav, { start: { view: 'details', input: { id: 'z9', tab: 2 } } });
  assert.equal(find(session.current(), 'which').props['value'], 'z9/2');
  const bad = await open(nav, { start: { view: 'details', input: { id: 5 } } });
  assert.equal(bad.session.current().root, null);
  assert.ok(bad.session.current().diagnostics.some((x) => x.code === 'view.navigate'));
});

test('actions that need confirmation run only when the host supplies a confirm callback', async () => {
  const without = await open(nav);
  assert.equal(code(await without.session.event(find(without.session.current(), 'careful').key, 'press', {})), 'action.forbidden');
  const asked: string[] = [];
  const withConfirm = await open(nav, { confirm: async (p) => (asked.push(p.action), true) });
  assert.equal(code(await withConfirm.session.event(find(withConfirm.session.current(), 'careful').key, 'press', {})), 'ok');
  assert.deepEqual(asked, ['careful']);
  assert.equal(state(withConfirm.app)['count'], 100);
});

test('subscribe fires after the tree changes, mode changes restyle, and dispose stops everything', async () => {
  const { session } = await open(nav);
  const seen: string[] = [];
  const stop = session.subscribe((v) => seen.push(`${v.view}:${v.design.mode ?? 'base'}`));
  assert.equal(code(await session.setMode('dark')), 'ok');
  assert.equal(session.current().design.mode, 'dark');
  assert.equal(session.current().design.tokens.color['surface'], '#17191c');
  assert.equal(code(await session.setMode('Not A Name')), 'action.invalidInput');
  assert.equal(code(await session.setMode(null)), 'ok');
  assert.equal(session.current().design.tokens.color['surface'], '#ffffff');
  stop();
  await session.event(find(session.current(), 'go').key, 'press', {});
  assert.deepEqual(seen, ['home:dark', 'home:base']);
  const key = find(session.current(), 'back').key;
  await session.dispose();
  assert.equal(code(await session.event(key, 'press', {})), 'action.failed');
  assert.equal(code(await session.back()), 'action.failed');
});

test('an app with no visual surface gives an empty tree with a diagnostic', async () => {
  const { session } = await open(def({ state: { x: { type: 'integer', initial: 1 } } }));
  assert.equal(session.current().root, null);
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.missing'));
});
