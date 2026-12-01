/**
 * An app hears the release of every key it heard pressed on a canvas: when
 * the canvas stops taking events while the key is down (it leaves the view,
 * is hidden, is disabled, or a dialog of the app opens over it), the session
 * sends the release itself, once, after the request that caused it; a
 * release that comes later, or one with no press before it, is answered
 * without running the handler.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, code, def, find, findAll, open, state, testRegistry, viewDef, viewName } from './helpers.ts';
import { MAX_HELD_PER_NODE, MAX_HOLDING_NODES } from '../src/session.ts';
import type { LocalSession, ResolvedSurface } from '../src/index.ts';

const KEYS = ['ArrowRight', 'a', 'b'];
const heardStep = (who: string) => ({ set: 'state.heard', to: `=state.heard + ['${who}:' + event.key + ':' + event.phase + (event.repeat ? ':repeat' : '')]` });
const pressOf = (key: string) => `event.key == '${key}' && event.phase == 'down' && !event.repeat`;
const down = (key: string, repeat = false) => ({ key, phase: 'down', repeat });
const up = (key: string) => ({ key, phase: 'up', repeat: false });

function board(id: string, extra: Record<string, unknown> = {}, then: unknown[] = [], keys: string[] = KEYS, first: unknown[] = []): Record<string, unknown> {
  const { props, ...rest } = extra as { props?: Record<string, unknown> };
  return { control: 'core:canvas', id, props: { label: id, keys: [...keys], scene: [], ...props }, on: { key: [...first, heardStep(id), ...then] }, ...rest };
}

function button(id: string, steps: unknown[]): Record<string, unknown> {
  return { control: 'core:button', id, props: { label: id }, on: { press: steps } };
}

const keyOf = (s: LocalSession, id: string): string => find(s.current(), id).key;
const heard = (s: Record<string, unknown>): string => (s['heard'] as string[]).join(' ');

test('a canvas that leaves the view with a key down hears its release after the request that took it away, before the next request; the canvas after it hears its own presses and releases', async () => {
  const d = viewDef(
    { control: 'core:stack', children: [board('one', { when: "state.mode == 'one'" }, [{ if: pressOf('ArrowRight'), then: [{ set: 'state.mode', to: 'two' }] }]), board('two', { when: "state.mode == 'two'" })] },
    { state: { mode: { type: 'string', initial: 'one' }, heard: { type: 'string[]', initial: [] } } },
  );
  const { app, session } = await open(d);
  assert.equal(code(await session.event(keyOf(session, 'one'), 'key', down('ArrowRight'))), 'ok');
  // The next request runs after the release.
  const two = keyOf(session, 'two');
  assert.equal(code(await session.event(two, 'key', down('ArrowRight', true))), 'ok');
  assert.equal(code(await session.event(two, 'key', up('ArrowRight'))), 'ok');
  await session.settled();
  assert.equal(heard(state(app)), 'one:ArrowRight:down one:ArrowRight:up two:ArrowRight:down:repeat two:ArrowRight:up');
  await session.dispose();
});

test('a release is heard once: a later release of the same key is answered without the handler, and so is a release with no press before it', async () => {
  const d = viewDef(
    { control: 'core:stack', children: [board('cv', { props: { hidden: '=state.hide' } }), button('hide', [{ set: 'state.hide', to: true }]), button('show', [{ set: 'state.hide', to: false }])] },
    { state: { hide: { type: 'boolean', initial: false }, heard: { type: 'string[]', initial: [] } } },
  );
  const { app, session } = await open(d);
  const cv = keyOf(session, 'cv');
  // A release with no press before it.
  assert.equal(code(await session.event(cv, 'key', up('a'))), 'ok');
  // A press and its release, then the same release again.
  await session.event(cv, 'key', down('a'));
  await session.event(cv, 'key', up('a'));
  assert.equal(code(await session.event(cv, 'key', up('a'))), 'ok');
  await session.settled();
  assert.equal(heard(state(app)), 'cv:a:down cv:a:up');
  // Released while hidden, then shown again: the release the painter sends later is not heard again.
  await session.event(cv, 'key', down('b'));
  await session.event(keyOf(session, 'hide'), 'press', {});
  await session.settled();
  assert.equal(heard(state(app)), 'cv:a:down cv:a:up cv:b:down cv:b:up');
  assert.match(code(await session.event(cv, 'key', up('b'))), /^action\./, 'a hidden canvas takes no events');
  await session.event(keyOf(session, 'show'), 'press', {});
  assert.equal(code(await session.event(cv, 'key', up('b'))), 'ok');
  // A new press holds the key again, and its release is heard.
  await session.event(cv, 'key', down('b'));
  await session.event(cv, 'key', up('b'));
  await session.settled();
  assert.equal(heard(state(app)), 'cv:a:down cv:a:up cv:b:down cv:b:up cv:b:down cv:b:up');
  await session.dispose();
});

test('a canvas that is disabled, or that a dialog of the app covers, hears the release of each key it holds, in the order pressed', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        board('cv', { props: { disabled: '=state.off' } }, [{ if: pressOf('b'), then: [{ set: 'state.paused', to: true }] }]),
        { control: 'core:dialog', id: 'pause', props: { title: 'Paused' }, bind: { open: 'state.paused' }, on: { dismiss: [{ set: 'state.paused', to: false }] }, children: [{ control: 'core:text', props: { value: 'Waiting.' } }] },
        button('off', [{ set: 'state.off', to: true }]),
      ],
    },
    { state: { off: { type: 'boolean', initial: false }, paused: { type: 'boolean', initial: false }, heard: { type: 'string[]', initial: [] } } },
  );
  const { app, session } = await open(d);
  const cv = keyOf(session, 'cv');
  await session.event(cv, 'key', down('a'));
  // b opens the dialog over the canvas while a is still down.
  await session.event(cv, 'key', down('b'));
  await session.settled();
  assert.equal(heard(state(app)), 'cv:a:down cv:b:down cv:a:up cv:b:up');
  assert.match(code(await session.event(cv, 'key', up('a'))), /^action\./, 'the canvas behind the dialog takes no events');
  await session.event(keyOf(session, 'pause'), 'dismiss', {});
  assert.equal(code(await session.event(cv, 'key', up('a'))), 'ok');
  assert.equal(code(await session.event(cv, 'key', up('b'))), 'ok');
  await session.settled();
  assert.equal(heard(state(app)), 'cv:a:down cv:b:down cv:a:up cv:b:up');
  // Disabled while a key is down.
  await session.event(cv, 'key', down('ArrowRight'));
  await session.event(keyOf(session, 'off'), 'press', {});
  await session.settled();
  assert.equal(heard(state(app)), 'cv:a:down cv:b:down cv:a:up cv:b:up cv:ArrowRight:down cv:ArrowRight:up');
  await session.dispose();
});

test('a canvas of a part leaves with a key down: the part hears the release, with the bindings the node had', async () => {
  const stage = def(
    {
      state: { heard: { type: 'string[]', initial: [] } },
      exports: { views: ['play'] },
      surfaces: { visual: { start: 'play', views: { play: { body: board('stage') } } } },
    },
    'com.example.stage',
  );
  const parent = def({
    uses: { catalogs: { core: CORE }, definitions: { stageApp: { id: 'com.example.stage', version: '^1.0.0' } } },
    parts: { level: { definition: 'stageApp' } },
    state: { playing: { type: 'boolean', initial: true } },
    surfaces: {
      visual: {
        start: 'home',
        views: { home: { body: { control: 'core:stack', children: [{ part: 'level', view: 'play', when: 'state.playing' }, button('stop', [{ set: 'state.playing', to: false }])] } } },
      },
    },
  });
  const { app, session } = await open(parent, {}, { registry: testRegistry([stage]) });
  const cv = find(session.current(), (n) => n.control?.endsWith(':canvas') === true).key;
  await session.event(cv, 'key', down('a'));
  await session.event(keyOf(session, 'stop'), 'press', {});
  await session.settled();
  assert.equal(heard(state(app.parts['level']!)), 'stage:a:down stage:a:up');
  await session.dispose();
});

test('what a release run by the session does: a confirmation is answered no without asking, a navigation is ignored, and a failure is shown nowhere and noted for the host', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        // An action with a confirmation runs before anything the handler changes.
        board('cv', { when: '!state.gone' }, [{ if: "event.phase == 'up'", then: [{ navigate: 'other' }] }], KEYS, [{ if: "event.phase == 'up'", then: [{ run: 'risky' }] }]),
        board('bad', { when: '!state.gone' }, [{ if: "event.phase == 'up'", then: [{ set: 'state.count', to: '=state.count + 1' }, { run: 'fail' }] }]),
        button('leave', [{ set: 'state.gone', to: true }]),
      ],
    },
    {
      state: { gone: { type: 'boolean', initial: false }, heard: { type: 'string[]', initial: [] }, risked: { type: 'integer', initial: 0 }, count: { type: 'integer', initial: 0 } },
      actions: {
        risky: { description: 'Needs a yes.', confirm: { message: 'Sure?' }, steps: [{ set: 'state.risked', to: '=state.risked + 1' }] },
        fail: { description: 'Always fails.', steps: [{ fail: 'custom.no', message: 'no' }] },
      },
    },
    { other: { title: 'Other', body: { control: 'core:text', props: { value: 'Elsewhere' } } } },
  );
  const { app, session } = await open(d);
  await session.event(keyOf(session, 'cv'), 'key', down('a'));
  await session.event(keyOf(session, 'bad'), 'key', down('a'));
  await session.event(keyOf(session, 'leave'), 'press', {});
  await session.settled();
  const s = state(app);
  assert.equal(s['risked'], 0, 'the confirmation was answered no');
  assert.equal(s['count'], 0, 'the failed release changed nothing');
  assert.equal(viewName(session.current()), 'home', 'the navigation was ignored');
  const surface: ResolvedSurface = session.current();
  assert.equal(surface.questions.length, 0, 'nothing was asked');
  assert.ok(findAll(surface, (n) => n.error !== undefined && n.error !== null).length === 0, 'no failure is shown at a node');
  assert.ok(session.hostDiagnostics().some((d) => d.code === 'view.release'));
  await session.dispose();
});

test(`a node remembers at most ${MAX_HELD_PER_NODE} keys held, and at most ${MAX_HOLDING_NODES} nodes hold keys`, async () => {
  const many = [...'abcdefghijklmnopqrstuvwxyz0123456789'].slice(0, MAX_HELD_PER_NODE + 1);
  const boards = Array.from({ length: MAX_HOLDING_NODES + 1 }, (_, i) => board(`n${i}`, { when: '!state.gone' }, [], ['a']));
  const d = viewDef(
    { control: 'core:stack', children: [board('cv', { when: '!state.gone' }, [], many), ...boards, button('leave', [{ set: 'state.gone', to: true }])] },
    { state: { gone: { type: 'boolean', initial: false }, heard: { type: 'string[]', initial: [] } } },
  );
  const { app, session } = await open(d);
  const cv = keyOf(session, 'cv');
  for (const k of many) await session.event(cv, 'key', down(k));
  // One node holds keys already: the other nodes that may hold are one fewer than the bound.
  for (let i = 0; i <= MAX_HOLDING_NODES; i++) await session.event(keyOf(session, `n${i}`), 'key', down('a'));
  await session.event(keyOf(session, 'leave'), 'press', {});
  await session.settled();
  const all = state(app)['heard'] as string[];
  assert.equal(all.filter((h) => h.startsWith('cv:') && h.endsWith(':up')).length, MAX_HELD_PER_NODE);
  assert.equal(all.filter((h) => h.startsWith('n') && h.endsWith(':up')).length, MAX_HOLDING_NODES - 1);
  await session.dispose();
});

test('a session disposed while keys are held sends nothing more', async () => {
  const d = viewDef(
    { control: 'core:stack', children: [board('cv', { when: '!state.gone' })] },
    { state: { gone: { type: 'boolean', initial: false }, heard: { type: 'string[]', initial: [] } }, actions: { leave: { description: 'Takes the canvas away.', steps: [{ set: 'state.gone', to: true }] } } },
  );
  const { app, session } = await open(d);
  await session.event(keyOf(session, 'cv'), 'key', down('a'));
  await session.dispose();
  assert.ok((await app.invoke('leave', {}, { surface: null })).ok);
  await app.settled();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(heard(state(app)), 'cv:a:down');
});
