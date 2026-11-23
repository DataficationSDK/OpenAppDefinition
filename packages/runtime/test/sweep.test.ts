/**
 * Where an expression that fails is contained (core section 17) for the
 * places no other test file covers: an expression that does not parse, an
 * `each` step over a failing `in`, a stored `initial`, a `config` member,
 * and a `require` entry's `that`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, def, loadOk, makeHost, state } from './helpers.ts';

const NONE = { surface: null } as const;

test('an expression that does not parse fails with expression.syntax', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, def({ state: { n: { type: 'integer', initial: 1 } } }));
  const r = app.tryEvaluate('=1 +');
  assert.equal(r.ok ? null : r.error.code, 'expression.syntax');
  assert.equal(app.evaluate('=1 +'), null);
});

test('a failing each.in fails its step; a failing require that counts as not true; a failing stored initial gives null', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: {
        zero: { type: 'integer', scope: 'shared', initial: 0 },
        broken: { type: 'integer?', scope: 'shared', initial: '=1 / (size(env.timezone) - 3)' },
        log: { type: 'any[]', scope: 'shared', initial: [] },
      },
      actions: {
        loop: { description: 'L.', steps: [{ each: '[1, 2].map(x, x / state.zero)', do: [{ append: 'state.log', value: '=item' }] }] },
        guarded: { description: 'G.', require: [{ that: '1 / state.zero > 0', message: 'never' }], steps: [{ append: 'state.log', value: 'ran' }] },
      },
    }),
  );
  assert.equal(state(app)['broken'], null);
  assert.ok(app.diagnostics().some((d) => d.code === 'expression.error'));
  const loop = await app.invoke('loop', {}, NONE);
  assert.equal(loop.ok ? null : loop.error.code, 'expression.error');
  const guarded = await app.invoke('guarded', {}, NONE);
  assert.equal(guarded.ok ? null : guarded.error.code, 'action.refused');
  assert.deepEqual(state(app)['log'], []);
});

test('a failing config member is left unsupplied, so the host supplies it, or the capability is missing', async () => {
  const desk = new FakeProvider('test.desk', 'org.openappdefinition.test:desk', { status: () => 'open' });
  const d = def({
    capabilities: { desk: { contract: 't:desk', description: 'Desk.', required: false, config: { team: '=string(1 / 0)' } } },
  });
  const supplied = makeHost({ providers: [desk], config: (ctx) => (ctx.field === 'team' ? 'blue' : undefined) });
  const one = await loadOk(supplied.host, d, undefined, 'one');
  assert.equal(one.report.items.find((i) => i.kind === 'capability' && i.name === 'desk')?.status, 'satisfied');
  assert.deepEqual(desk.connects, [{ team: 'blue' }]);
  const none = makeHost({ providers: [desk] });
  const two = await loadOk(none.host, d, undefined, 'two');
  assert.equal(two.report.items.find((i) => i.kind === 'capability' && i.name === 'desk')?.status, 'missing');
  assert.equal(two.evaluate('=capabilities.desk.available'), false);
});
