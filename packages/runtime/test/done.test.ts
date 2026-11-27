/**
 * What an action says once it has been done (core.md section 8, "Saying it
 * was done"): the message is evaluated once, after the steps succeeded, with
 * the input, the state the steps left and the output; whoever invoked the
 * action from outside hears it, and an action another action, a rule, a
 * flow or a parent ran says nothing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentFor, alice, def, loadOk, makeHost, state, testRegistry } from './helpers.ts';
import type { App } from '../src/index.ts';

const NONE = { surface: null } as const;
const VISUAL = { surface: 'visual' } as const;
const H = (n: number) => `/surfaces/visual/views/home/body/children/${n}/on/press`;

/** A message that fails each time it is evaluated, so that every evaluation leaves a diagnostic. */
const FAILS = "=int('not a number') > 0 ? 'never' : 'never'";

const notes = () =>
  def({
    state: {
      notes: { type: 'string[]', initial: [] },
      count: { type: 'integer', initial: 0 },
      code: { type: 'string', initial: 'K-4471', sensitive: true },
      flowState: { type: 'string', initial: '' },
    },
    actions: {
      save: {
        description: 'Save a note.',
        input: { text: { type: 'string', description: 'The note.' } },
        output: 'integer',
        done: { message: '=`Saved   "${input.text}":\n${output} of ${size(state.notes)} notes.`' },
        steps: [{ append: 'state.notes', value: '=input.text' }, { set: 'state.count', to: '=state.count + 1' }, { return: '=size(state.notes)' }],
      },
      plain: { description: 'Says nothing to read.', done: { message: '=`${output}`' }, steps: [{ set: 'state.count', to: '=state.count + 1' }] },
      refused: { description: 'Refuses.', require: [{ that: 'false', message: 'No.' }], done: { message: FAILS }, steps: [] },
      failing: { description: 'Fails in its steps.', done: { message: FAILS }, steps: [{ set: 'state.count', to: 1 }, { fail: 'note.failed', message: 'It failed.' }] },
      broken: { description: 'Its message fails.', done: { message: FAILS }, steps: [{ set: 'state.count', to: 7 }] },
      number: { description: 'Its message is a number.', done: { message: '=42' }, steps: [] },
      blank: { description: 'Its message is blank once cleaned.', done: { message: '=" \\n\\t "' }, steps: [] },
      long: { description: 'Its message is long.', done: { message: 'word '.repeat(80) }, steps: [] },
      quiet: { description: 'Run by others only.', done: { message: FAILS }, steps: [{ set: 'state.count', to: '=state.count + 10' }] },
      outer: { description: 'Runs quiet.', done: { message: '=`Outer done, count ${state.count}.`' }, steps: [{ run: 'quiet' }] },
      trigger: { description: 'A rule follows it.', steps: [{ set: 'state.count', to: 0 }] },
      move: { description: 'Moves the flow.', steps: [{ send: 'go', to: 'pipeline' }] },
      secret: { description: 'Says the code.', done: { message: '=`The code is ${state.code}.`' }, steps: [] },
      confirmed: { description: 'Asks first.', confirm: true, done: { message: FAILS }, steps: [] },
    },
    rules: { follow: { description: 'Runs quiet after trigger.', when: { event: 'action:trigger' }, do: [{ run: 'quiet' }] } },
    flows: {
      pipeline: { description: 'A flow that runs quiet.', initial: 'start', states: { start: { on: { go: { to: 'end', do: [{ run: 'quiet' }] } } }, end: { final: true } } },
    },
    surfaces: {
      agent: { resources: { include: ['count'] } },
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:button', props: { label: 'Save' }, on: { press: [{ run: 'save', with: { text: 'a' } }, { run: 'plain' }, { navigate: 'other' }] } },
                { control: 'core:button', props: { label: 'Save, then fail' }, on: { press: [{ run: 'save', with: { text: 'b' } }, { set: 'state.count', to: '=int(\'x\')' }] } },
                { control: 'core:button', props: { label: 'Outer' }, on: { press: { run: 'outer' } } },
                { control: 'core:button', props: { label: 'Handled' }, on: { press: [{ run: 'save', with: { text: 'c' } }, { run: 'failing', onError: [] }] } },
                { control: 'core:button', props: { label: 'Nothing said' }, on: { press: { set: 'state.count', to: 3 } } },
              ],
            },
          },
          other: { body: { control: 'core:text', props: { value: 'Other' } } },
        },
      },
    },
  });

/** The diagnostics a done message left, by the action it belongs to. */
const doneDiagnostics = (a: App, action: string): string[] => a.diagnostics().filter((d) => d.message.includes(`done message of ${action}`)).map((d) => d.code);

test('an invocation that succeeds carries its message, made from the input, the state the steps left and the output, on one line', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'n');
  const r = await a.invoke('save', { text: 'milk' }, NONE);
  assert.ok(r.ok);
  assert.equal(r.output, 1);
  assert.deepEqual(r.done, { message: 'Saved "milk": 1 of 1 notes.', by: 'app' });
  // Without a return the output is null, which the message reads as such.
  const p = await a.invoke('plain', {}, NONE);
  assert.deepEqual(p.ok && p.done, { message: 'null', by: 'app' });
  // An action without a message carries none.
  const t = await a.invoke('trigger', {}, NONE);
  assert.ok(t.ok);
  assert.equal(Object.hasOwn(t, 'done'), false);
});

test('a message is never evaluated for an invocation that failed or was refused or declined', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'n');
  const refused = await a.invoke('refused', {}, NONE);
  assert.equal(refused.ok, false);
  const failed = await a.invoke('failing', {}, NONE);
  assert.equal(!failed.ok && failed.error.code, 'note.failed');
  assert.equal(Object.hasOwn(failed, 'done'), false);
  const declined = await a.invoke('confirmed', {}, { ...NONE, confirm: async () => false });
  assert.equal(!declined.ok && declined.error.code, 'action.declined');
  for (const name of ['refused', 'failing', 'confirmed']) assert.deepEqual(doneDiagnostics(a, name), [], name);
});

test('a message that fails, is not text or is blank is no message: the action has still succeeded, and a failure is reported once', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'n');
  const r = await a.invoke('broken', {}, NONE);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(Object.hasOwn(r, 'done'), false);
  assert.equal(state(a)['count'], 7, 'the writes are kept');
  assert.deepEqual(doneDiagnostics(a, 'broken'), ['expression.error'], 'evaluated once');
  const n = await a.invoke('number', {}, NONE);
  assert.ok(n.ok && !Object.hasOwn(n, 'done'));
  assert.deepEqual(doneDiagnostics(a, 'number'), ['expression.error']);
  const b = await a.invoke('blank', {}, NONE);
  assert.ok(b.ok && !Object.hasOwn(b, 'done'));
  assert.deepEqual(doneDiagnostics(a, 'blank'), ['expression.error']);
});

test('a long message is cut at 200 characters with an ellipsis', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'n');
  const r = await a.invoke('long', {}, NONE);
  const text = r.ok ? r.done?.message ?? '' : '';
  assert.equal([...text].length, 200);
  assert.ok(text.endsWith('…'));
  assert.ok(text.startsWith('word word'));
});

test('an action run by another action, a rule or a flow says nothing, and its message is not evaluated', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'n');
  const outer = await a.invoke('outer', {}, NONE);
  assert.deepEqual(outer.ok && outer.done, { message: 'Outer done, count 10.', by: 'app' }, 'the outer action says its own words, with the state its steps left');
  await a.invoke('trigger', {}, NONE);
  await a.settled();
  assert.equal(state(a)['count'], 10, 'the rule ran quiet');
  await a.invoke('move', {}, NONE);
  await a.settled();
  assert.equal(state(a)['count'], 20, 'the flow ran quiet');
  assert.deepEqual(doneDiagnostics(a, 'quiet'), [], 'quiet was run three times and its message never evaluated');
});

test('a visual handler hears the message of the last action its own run steps ran, and only when the handler succeeds', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'n');
  const navigated: string[] = [];
  const r = await a.dispatch(H(0), { ...VISUAL, view: {}, viewState: {}, navigate: (t) => void navigated.push(t) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(r.done, { message: 'null', by: 'app' }, 'the last action with a message: plain, after save');
  assert.deepEqual(navigated, ['other'], 'the handler went on to navigate, and the message is still carried');
  // A handler that fails after its run keeps nothing, and says nothing.
  const failed = await a.dispatch(H(1), { ...VISUAL, view: {}, viewState: {} });
  assert.equal(failed.ok, false);
  assert.equal(Object.hasOwn(failed, 'done'), false);
  assert.deepEqual(state(a)['notes'], ['a']);
  // An action run by the action the handler ran says nothing of its own.
  const outer = await a.dispatch(H(2), { ...VISUAL, view: {}, viewState: {} });
  assert.deepEqual(outer.ok && outer.done, { message: 'Outer done, count 12.', by: 'app' });
  assert.deepEqual(doneDiagnostics(a, 'quiet'), []);
  // A run whose failure the handler handles says nothing; the one before it does.
  const handled = await a.dispatch(H(3), { ...VISUAL, view: {}, viewState: {} });
  assert.deepEqual(handled.ok && handled.done, { message: 'Saved "c": 2 of 2 notes.', by: 'app' });
  assert.deepEqual(doneDiagnostics(a, 'failing'), []);
  // A handler that runs no action says nothing.
  const none = await a.dispatch(H(4), { ...VISUAL, view: {}, viewState: {} });
  assert.ok(none.ok && !Object.hasOwn(none, 'done'));
});

test('an agent hears the message in its result; one made from a value it may not read is replaced by the host\'s words', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, notes(), alice, 'n');
  const agent = agentFor(alice);
  assert.ok(a.delegate(agent, { actions: ['save', 'secret'], resources: ['count'] }).ok);
  const ag = await loadOk(host, notes(), agent, 'n');
  const r = await ag.invoke('save', { text: 'tea' }, { surface: 'agent' });
  assert.deepEqual(r.ok && r.done, { message: 'Saved "tea": 1 of 1 notes.', by: 'app' });
  const s = await ag.invoke('secret', {}, { surface: 'agent' });
  assert.ok(s.ok);
  assert.equal(s.done?.by, 'host');
  assert.ok(!(s.done?.message ?? '').includes('K-4471'));
  // The person reads the code, so the person hears it.
  const mine = await a.invoke('secret', {}, NONE);
  assert.deepEqual(mine.ok && mine.done, { message: 'The code is K-4471.', by: 'app' });
});

test('a parent that runs an action of a part gets its output only; the part\'s own view and an agent hear the part\'s message', async () => {
  const part = {
    oad: '0.2',
    id: 'com.example.done-part',
    version: '1.0.0',
    meta: { name: 'Counter', description: 'Counts.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state: { n: { type: 'integer', initial: 0 } },
    actions: { bump: { description: 'Count one.', output: 'integer', done: { message: '=`Counted ${output}.`' }, steps: [{ set: 'state.n', to: '=state.n + 1' }, { return: '=state.n' }] } },
    exports: { actions: ['bump'], views: ['panel'] },
    surfaces: { visual: { start: 'panel', views: { panel: { body: { control: 'core:button', props: { label: 'Count' }, on: { press: { run: 'bump' } } } } } } },
  };
  const parent = def({
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { counter: { id: 'com.example.done-part', version: '^1.0.0' } } },
    parts: { counter: { definition: 'counter' } },
    actions: { twice: { description: 'Count twice.', output: 'integer', steps: [{ run: 'counter.bump' }, { run: 'counter.bump', as: 'n' }, { return: '=n' }] } },
    surfaces: {
      agent: { tools: { include: ['twice', 'counter.bump'] } },
      visual: { start: 'home', views: { home: { body: { control: 'core:button', props: { label: 'Count here' }, on: { press: { run: 'counter.bump' } } } } } },
    },
  });
  const { host } = makeHost({ registry: testRegistry([part]) });
  const a = await loadOk(host, parent, alice, 'p');
  const twice = await a.invoke('twice', {}, NONE);
  assert.ok(twice.ok && twice.output === 2 && !Object.hasOwn(twice, 'done'));
  const here = await a.dispatch('/surfaces/visual/views/home/body/on/press', { ...VISUAL, view: {}, viewState: {} });
  assert.ok(here.ok, JSON.stringify(here));
  assert.equal(Object.hasOwn(here, 'done'), false, 'the parent\'s own handler ran a part\'s action');
  const own = await a.parts['counter']!.dispatch('/surfaces/visual/views/panel/body/on/press', { ...VISUAL, view: {}, viewState: {} });
  assert.deepEqual(own.ok && own.done, { message: 'Counted 4.', by: 'app' }, 'the part\'s own view');
  const agent = agentFor(alice);
  assert.ok(a.delegate(agent, { actions: ['twice', 'counter.bump'] }).ok);
  const ag = await loadOk(host, parent, agent, 'p');
  const tool = await ag.invoke('counter.bump', {}, { surface: 'agent' });
  assert.deepEqual(tool.ok && tool.done, { message: 'Counted 5.', by: 'app' });
});
