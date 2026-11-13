import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alice, def, loadOk, makeHost, state } from './helpers.ts';

test('a minimal app loads, runs an action and derives state', async () => {
  const { host } = makeHost();
  const d = def({
    state: {
      goal: { type: 'number', initial: 100 },
      saved: { type: 'number', initial: 0 },
      remaining: { type: 'number', derive: 'state.goal - state.saved' },
    },
    actions: {
      save: {
        description: 'Save money.',
        input: { amount: { type: 'number', description: 'How much.' } },
        allow: 'input.amount > 0',
        steps: [{ set: 'state.saved', to: '=state.saved + input.amount' }, { return: '=state.remaining' }],
      },
    },
  });
  const app = await loadOk(host, d);
  assert.equal(state(app)['remaining'], 100);
  const r = await app.invoke('save', { amount: 30 }, { principal: alice, surface: null });
  assert.deepEqual(r.ok && r.output, 70);
  assert.equal(state(app)['remaining'], 70);
  const bad = await app.invoke('save', { amount: -1 }, { principal: alice, surface: null });
  assert.equal(!bad.ok && bad.error.code, 'action.forbidden');
  await app.dispose();
});
