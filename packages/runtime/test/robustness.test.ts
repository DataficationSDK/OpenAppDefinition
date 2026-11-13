import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, alice, def, loadOk, makeHost, state, ticks } from './helpers.ts';
import type { CodeRunner } from '../src/index.ts';

const ctx = { principal: alice, surface: null } as const;

test('prototype-named keys and names stay data', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: {
        constructor: { type: 'number', initial: 1 },
        toString: { type: 'number', derive: 'state.constructor + 1' },
        bag: { type: { type: 'object', additionalProperties: true }, initial: {} },
      },
      actions: {
        hasOwnProperty: { description: 'H.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.bag', to: '=input.v' }, { set: 'state.constructor', to: 5 }] },
      },
    }),
  );
  const hostile = JSON.parse('{"__proto__": {"polluted": 1}, "constructor": {"prototype": {"polluted": 1}}}');
  const r = await app.invoke('hasOwnProperty', { v: hostile }, ctx);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  assert.equal(state(app)['toString'], 6);
  assert.deepEqual(Object.keys(state(app)['bag'] as object).sort(), ['__proto__', 'constructor']);
  assert.equal(app.read('__proto__', { principal: alice }).ok, false);
  const missing = await app.invoke('__proto__', {}, ctx);
  assert.equal(missing.ok ? null : missing.error.code, 'action.forbidden');
});

test('values outside JSON and enormous inputs are refused, not crashed on', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { v: { type: 'any', initial: null }, n: { type: 'integer', initial: 0 } },
      actions: {
        put: { description: 'P.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.v', to: '=input.v' }] },
        big: { description: 'B.', steps: [{ set: 'state.n', to: '=size(range(1000000).map(x, x))' }] },
      },
    }),
  );
  const cyclic: Record<string, unknown> = {};
  cyclic['self'] = cyclic;
  for (const bad of [cyclic, { f: () => 1 }, { n: Number.NaN }, new Date(), [1, , 3]]) {
    const r = await app.invoke('put', { v: bad }, ctx);
    assert.equal(r.ok ? null : r.error.code, 'action.invalidInput');
  }
  const big = await app.invoke('big', {}, ctx);
  assert.equal(big.ok ? null : big.error.code, 'expression.error');
  assert.ok((await app.invoke('put', { v: Array.from({ length: 50_000 }, (_, i) => i) }, ctx)).ok);
  assert.equal((state(app)['v'] as unknown[]).length, 50_000);
});

test('expression errors everywhere are contained', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: {
        zero: { type: 'number', initial: 0 },
        bad: { type: 'number?', derive: 'state.zero / state.zero' },
        log: { type: 'string[]', initial: [] },
      },
      actions: {
        step: { description: 'S.', steps: [{ set: 'state.log', to: '=[string(1 / state.zero)]' }] },
        guard: { description: 'G.', steps: [{ if: '1 / state.zero > 0', then: [{ append: 'state.log', value: 'then' }], else: [{ append: 'state.log', value: 'else' }] }, { remove: 'state.log', where: "item.missing == 'x'" }] },
      },
      rules: { r: { description: 'R.', when: { becomes: 'state.zero / 0 > 1' }, do: [] } },
    }),
  );
  assert.equal(state(app)['bad'], null);
  const r = await app.invoke('step', {}, ctx);
  assert.equal(r.ok ? null : r.error.code, 'expression.error');
  assert.ok((await app.invoke('guard', {}, ctx)).ok);
  assert.deepEqual(state(app)['log'], ['else'], 'failing guards count as false; remove keeps elements whose where fails');
});

test('a code runner that throws, hangs or returns garbage fails the step with a code error', async () => {
  let mode = 'ok';
  const runner: CodeRunner = {
    async validate() {},
    async run(_m, input) {
      if (mode === 'throw') throw Object.assign(new Error('nope'), { code: 'code.failed' });
      if (mode === 'limit') throw Object.assign(new Error('slow'), { code: 'code.limit' });
      if (mode === 'weird') throw 'a string';
      if (mode === 'hang') return new Promise(() => {});
      if (mode === 'garbage') return 'not an integer';
      return (input as { x: number }).x + 1;
    },
  };
  const { host, clock } = makeHost({ codeRunner: runner });
  const app = await loadOk(
    host,
    def({
      code: { inc: { description: 'Inc.', runtime: 'js', input: { x: { type: 'number' } }, output: 'integer', source: 'export default ({x}) => x + 1', limits: { timeMs: 20 } } },
      grants: { inc: { code: 'inc', reason: 'Inc.' } },
      actions: { go: { description: 'G.', input: { x: { type: 'number', description: 'x' } }, output: 'integer', steps: [{ code: 'inc', with: { x: '=input.x' }, as: 'y' }, { return: '=y' }] } },
    }),
  );
  const run = async (m: string) => {
    mode = m;
    const p = app.invoke('go', { x: 1 }, ctx);
    await ticks();
    clock.advance(2000);
    const r = await p;
    return r.ok ? r.output : r.error.code;
  };
  assert.equal(await run('ok'), 2);
  assert.equal(await run('throw'), 'code.failed');
  assert.equal(await run('limit'), 'code.limit');
  assert.equal(await run('weird'), 'code.failed');
  assert.equal(await run('hang'), 'code.limit');
  assert.equal(await run('garbage'), 'code.failed');
  const g = host.grants.list({ kind: 'code' })[0]!;
  host.grants.revoke(g.id, alice);
  assert.equal(await run('ok'), 'grant.denied');
});

test('a provider that throws or hangs while connecting leaves an optional capability unavailable', async () => {
  const thrower = new FakeProvider('com.t', 'org.openappdefinition.test:lookup');
  thrower.connect = () => {
    throw new Error('no');
  };
  const { host } = makeHost({ providers: [thrower] });
  const d = def({ capabilities: { kv: { contract: 't:lookup', description: 'V.', required: false } }, grants: { r: { capability: 'kv', scopes: ['lookup.read'], reason: 'R.', required: false } } });
  const app = await loadOk(host, d);
  assert.match(String(app.report.items.find((i) => i.kind === 'capability')?.note), /could not be connected/);

  const hanger = new FakeProvider('com.h', 'org.openappdefinition.test:lookup');
  hanger.connect = () => new Promise(() => {}) as never;
  const { host: h2, clock } = makeHost({ providers: [hanger], callTimeoutMs: 1000 });
  const pending = h2.load(d, { principal: alice });
  await ticks();
  clock.advance(1000);
  const r = await pending;
  assert.ok(r.ok);
});

test('disposing an app cancels every timer, subscription and provider, and later calls fail cleanly', async () => {
  const kv = new FakeProvider('com.kv', 'org.openappdefinition.test:lookup', { get: () => 1 });
  const { host, clock, storage } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'V.' } },
      grants: { r: { capability: 'kv', scopes: ['lookup.read'], reason: 'R.' } },
      state: { n: { type: 'number', initial: 0, scope: 'shared' }, v: { type: 'any', source: { call: 'kv.get', with: { key: 'a' }, refresh: { every: 'PT1S', on: ['kv.changed'] } } } },
      rules: { tick: { description: 'T.', when: { every: 'PT1S' }, do: [{ set: 'state.n', to: '=state.n + 1' }] } },
      actions: { noop: { description: 'N.', steps: [] } },
    }),
  );
  await app.open('visual');
  await advance(clock, app, 2000);
  assert.ok(clock.pending > 0);
  await app.dispose();
  assert.equal(clock.pending, 0);
  assert.equal(kv.disposed, 1);
  assert.equal(kv.listeners.get('changed')?.size ?? 0, 0);
  kv.emit('changed', { key: 'a' });
  await storage.save({ app: 'com.example.test', instance: app.ref.instance, scope: 'shared', owner: '', entry: 'n' }, 99, (await storage.load({ app: 'com.example.test', instance: app.ref.instance, scope: 'shared', owner: '', entry: 'n' }))?.version ?? null);
  const r = await app.invoke('noop', {}, ctx);
  assert.equal(r.ok ? null : r.error.code, 'action.failed');
  assert.notEqual(state(app)['n'], 99);
});

test('listeners that throw do not break the app', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, def({ state: { n: { type: 'number', initial: 0 } }, actions: { inc: { description: 'I.', steps: [{ set: 'state.n', to: 1 }, { emit: 'done' }] } } }));
  app.subscribe(() => {
    throw new Error('bad listener');
  });
  app.onEvent(() => {
    throw new Error('bad listener');
  });
  assert.ok((await app.invoke('inc', {}, ctx)).ok);
  assert.equal(state(app)['n'], 1);
});
