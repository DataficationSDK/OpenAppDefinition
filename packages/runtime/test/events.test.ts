/**
 * App events reach `onEvent` listeners exactly when and as rules see them:
 * `emit` events, `action:<name>`, `flow:<name>` and a part's exported events,
 * only for work that committed, after the flush.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeProvider, advance, alice, def, here, loadOk, makeHost, readJson, state } from './helpers.ts';
import type { App } from '../src/index.ts';

const ctx = { surface: null } as const;

const eventsDef = def({
  state: {
    n: { type: 'integer', initial: 0 },
    seen: { type: 'string[]', initial: [] },
    ping: { type: 'integer', initial: 0 },
  },
  flows: {
    door: {
      description: 'A door.',
      initial: 'closed',
      states: {
        closed: { on: { open: { to: 'open' } } },
        open: { on: { close: { to: 'closed' } }, after: { PT10S: { to: 'closed' } } },
      },
    },
  },
  actions: {
    bump: { description: 'B.', input: { by: { type: 'integer', description: 'b' } }, output: 'integer', steps: [{ set: 'state.n', to: '=state.n + input.by' }, { emit: 'bumped', with: { n: '=state.n' } }, { return: '=state.n' }] },
    openDoor: { description: 'O.', steps: [{ send: 'open', to: 'door' }] },
    emitThenFail: { description: 'F.', steps: [{ emit: 'bumped', with: { n: -1 } }, { fail: 'action.failed', message: 'no' }] },
    innerFails: { description: 'I.', internal: true, steps: [{ emit: 'inner', with: null }, { fail: 'inner.broke', message: 'no' }] },
    outer: { description: 'O.', steps: [{ run: 'innerFails', onError: [{ set: 'state.n', to: 100 }] }] },
    loop: { description: 'L.', steps: [{ set: 'state.ping', to: '=state.ping + 1' }] },
  },
  rules: {
    // Rules see every kind of app event; the listener must see the same ones.
    onBumped: { description: 'R.', when: { event: 'bumped' }, do: [{ append: 'state.seen', value: 'bumped' }] },
    onAction: { description: 'R.', when: { event: 'action:bump' }, do: [{ append: 'state.seen', value: '=`action:bump ${event.output}`' }] },
    onFlow: { description: 'R.', when: { event: 'flow:door' }, do: [{ append: 'state.seen', value: '=`flow:door ${event.to}`' }] },
    // Each change re-triggers itself, so a cascade started by `loop` stops at the limit, keeping what it wrote.
    again: { description: 'R.', when: { changes: 'state.ping' }, do: [{ set: 'state.ping', to: '=state.ping + 1' }] },
  },
});

function listen(app: App): { name: string; payload: unknown; n: unknown }[] {
  const got: { name: string; payload: unknown; n: unknown }[] = [];
  // What the listener can read when told shows that the work was flushed first.
  app.onEvent((e) => got.push({ ...e, n: app.snapshot().state['n'] }));
  return got;
}

test('emit and action:<name> events reach listeners as rules see them, after the flush', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, eventsDef);
  const got = listen(app);
  const r = await app.invoke('bump', { by: 2 }, ctx);
  assert.ok(r.ok);
  assert.deepEqual(got, [
    { name: 'bumped', payload: { n: 2 }, n: 2 },
    { name: 'action:bump', payload: { input: { by: 2 }, output: 2 }, n: 2 },
  ]);
  assert.deepEqual(state(app)['seen'], ['bumped', 'action:bump 2'], 'the rules saw the same events');
});

test('flow:<name> events reach listeners for sent events and for after timers', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, eventsDef);
  await app.open('visual');
  const got = listen(app);
  assert.ok((await app.invoke('openDoor', {}, ctx)).ok);
  await advance(clock, app, 10_000);
  assert.deepEqual(
    got.map((e) => [e.name, e.payload]),
    [
      ['flow:door', { from: 'closed', to: 'open', event: 'open', key: null }],
      ['action:openDoor', { input: {}, output: null }],
      ['flow:door', { from: 'open', to: 'closed', event: null, key: null }],
    ],
  );
  assert.deepEqual(state(app)['seen'], ['flow:door open', 'flow:door closed']);
});

test('events of discarded work are not delivered', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, eventsDef);
  const got = listen(app);
  assert.equal((await app.invoke('emitThenFail', {}, ctx)).ok, false);
  assert.equal(got.length, 0, 'a failed action raises nothing');
  const loop = await app.invoke('loop', {}, ctx);
  assert.ok(loop.ok, 'a cascade that reaches the limit does not fail the action that started it');
  assert.deepEqual(got.map((e) => e.name), ['action:loop'], 'what the action committed is delivered');
  assert.equal(state(app)['ping'], 17, 'the action and sixteen levels of rules wrote, and the rule past the limit did not run');
  assert.ok((await app.invoke('outer', {}, ctx)).ok);
  assert.deepEqual(got.map((e) => e.name), ['action:loop', 'action:outer'], 'a nested run that failed raised nothing');
});

test('a part\'s events reach the part\'s listeners, and its exported events the parent\'s', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(host, readJson(join(here, 'fixtures/trip-planner.oad.json')));
  const parent = listen(app);
  const part = listen(app.parts['budget']!);
  assert.ok((await app.invoke('deposit', { amount: 300 }, ctx)).ok);
  assert.deepEqual(
    part.map((e) => e.name),
    ['action:logDeposit', 'goalReached'],
  );
  assert.deepEqual(part[0]!.payload, { input: { amount: 300 }, output: 0 });
  assert.deepEqual(
    parent.map((e) => [e.name, e.payload]),
    [
      ['action:deposit', { input: { amount: 300 }, output: 0 }],
      ['budget.goalReached', { logged: 300 }],
    ],
  );
});
