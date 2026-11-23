/**
 * Evaluation for renderers: `tryEvaluate`, `env.surface` in view bindings, a
 * cache that keeps nothing alive, and `env.now` that moves on while a view
 * is open.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { join } from 'node:path';
import { FakeProvider, advance, alice, def, here, loadOk, makeHost, readJson, state } from './helpers.ts';
import { COMPILE_CACHE_STRINGS, Compiler } from '../src/compile.ts';

const appDef = def({
  state: { goal: { type: 'number', initial: 10 }, nothing: { type: 'any', initial: null } },
});

test('tryEvaluate tells a failure from a value that is null; evaluate is unchanged', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, appDef);
  assert.deepEqual(app.tryEvaluate('=state.nothing'), { ok: true, value: null });
  assert.deepEqual(app.tryEvaluate({ a: '=state.goal * 2' }), { ok: true, value: { a: 20 } });
  const bad = app.tryEvaluate('=state.goal / 0');
  assert.equal(bad.ok, false);
  assert.equal(!bad.ok && bad.error.code, 'expression.error');
  assert.equal(typeof (!bad.ok && bad.error.message), 'string');
  assert.equal(app.tryEvaluate('=nope(').ok, false);
  assert.equal(app.evaluate('=state.goal / 0'), null);
  assert.equal(app.evaluate('=state.nothing'), null);
  assert.ok(app.diagnostics().some((d) => d.code === 'expression.error'), 'a failure leaves a diagnostic as evaluate does');
});

test('a scope may name the surface evaluating, seen as env.surface', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, appDef);
  assert.equal(app.evaluate('=env.surface'), null);
  assert.equal(app.evaluate('=env.surface', { surface: 'visual' }), 'visual');
  assert.equal(app.test("env.surface == 'voice'", { surface: 'voice' }), true);
  assert.equal(app.evaluate('=env.surface', { surface: 'bogus' as never }), null, 'an unknown surface is ignored');
  assert.equal(app.snapshot().env['surface'], null, 'the app\'s own env is untouched');
});

test('the string caches of a compiler are bounded', () => {
  const values = new Compiler();
  for (let i = 0; i < COMPILE_CACHE_STRINGS + 500; i++) values.value(`=${i} + 1`);
  assert.ok(values.cachedStrings <= COMPILE_CACHE_STRINGS, String(values.cachedStrings));
  const exprs = new Compiler();
  for (let i = 0; i < COMPILE_CACHE_STRINGS + 500; i++) exprs.expr(`${i} + 1`);
  assert.ok(exprs.cachedStrings <= COMPILE_CACHE_STRINGS, String(exprs.cachedStrings));
  const same = { a: '=1' };
  assert.equal(values.value(same), values.value(same), 'an object is still compiled once');
});

test('objects a renderer passes to evaluate are not kept alive', async () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const { host } = makeHost();
  const app = await loadOk(host, appDef);
  const refs: WeakRef<object>[] = [];
  (() => {
    for (let i = 0; i < 50; i++) {
      const props = { label: `=\`goal ${i} \${state.goal}\`` };
      refs.push(new WeakRef(props));
      assert.deepEqual(app.evaluate(props), { label: `goal ${i} 10` });
    }
  })();
  for (let round = 0; round < 10 && refs.some((r) => r.deref() !== undefined); round++) {
    await new Promise<void>((r) => setImmediate(r));
    gc();
  }
  assert.equal(refs.filter((r) => r.deref() !== undefined).length, 0);
});

test('env.now moves on each minute while a surface is open, for views that read it', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, def({ state: { n: { type: 'integer', initial: 0 } }, rules: { r: { description: 'R.', when: { changes: 'state.n' }, do: [] } } }));
  const changes: string[][] = [];
  app.subscribe((c) => changes.push(c.changed));
  const records = () => host.audit.query({ app: app.ref }).length;
  await advance(clock, app, 5 * 60_000);
  assert.deepEqual(changes, [], 'nothing happens while no surface is open');
  await app.open('visual');
  const before = records();
  const shown = () => app.evaluate('=env.now', { surface: 'visual' });
  assert.equal(shown(), '2026-03-02T09:05:00Z');
  await advance(clock, app, 60_000);
  assert.deepEqual(changes, [['env.now']]);
  assert.equal(shown(), '2026-03-02T09:06:00Z');
  assert.equal(app.snapshot().env['now'], '2026-03-02T09:06:00Z');
  await advance(clock, app, 60_000);
  await advance(clock, app, 60_000);
  assert.deepEqual(changes, [['env.now'], ['env.now'], ['env.now']]);
  assert.equal(records(), before, 'no rule ran and nothing was recorded');
  assert.equal(state(app)['n'], 0);
  await app.close('visual');
  await advance(clock, app, 5 * 60_000);
  assert.equal(changes.length, 3, 'and it stops when the last surface closes');
  void alice;
});

test('env.now and env.today move on for open views of an app whose derived state reads env', async () => {
  const { host, clock } = makeHost({}, '2026-03-02T23:59:30Z');
  const app = await loadOk(
    host,
    def({ state: { deadline: { type: 'datetime', initial: '2026-03-03T00:01:00Z' }, late: { type: 'boolean', derive: 'env.now > state.deadline' } } }),
  );
  const changes: string[][] = [];
  app.subscribe((c) => changes.push(c.changed));
  await app.open('visual');
  await advance(clock, app, 60_000);
  assert.deepEqual(changes, [['env.now', 'env.today']]);
  await advance(clock, app, 60_000);
  // One notice per change: the derived value and the environment it read moved together.
  assert.deepEqual(changes, [['env.now', 'env.today'], ['state.late', 'env.now']]);
  assert.equal(state(app)['late'], true);
});

test('the parts of an open app hear env.now move on too', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host, clock } = makeHost({ providers: [bank] });
  const app = await loadOk(host, readJson(join(here, 'fixtures/trip-planner.oad.json')));
  const heard: string[][] = [];
  app.parts['budget']!.subscribe((c) => heard.push(c.changed));
  await app.open('visual');
  await advance(clock, app, 60_000);
  assert.deepEqual(heard, [['env.now']]);
  assert.equal(app.parts['budget']!.evaluate('=env.now'), '2026-03-02T09:01:00Z');
});
