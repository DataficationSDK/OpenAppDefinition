/**
 * Code (core section 11) and parts (core section 13), sentence by sentence
 * where the runtime is the one to carry them out: the module runtimes a
 * host runs, results that are not data, limits and their cap; driven
 * inputs and `becomes`, a driven value that does not conform, a definition
 * included twice, and a rate for each request on a mapped capability.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, def, loadOk, makeHost, state, testRegistry } from './helpers.ts';
import type { CodeRunner } from '../src/index.ts';

const NONE = { surface: null } as const;

function runner(result: () => unknown, seen: { timeMs?: number; memoryMb?: number }[] = []): CodeRunner {
  return {
    async run(_module, _input, limits) {
      seen.push({ ...limits });
      return result();
    },
  };
}

function codeApp(module: Record<string, unknown>) {
  return def({
    code: { f: { description: 'F.', runtime: 'js', input: {}, source: 'export default () => 1', ...module } },
    grants: { f: { code: 'f', reason: 'Run f.' } },
    state: { out: { type: 'any', initial: null } },
    actions: { go: { description: 'G.', steps: [{ code: 'f', with: {}, as: 'y' }, { set: 'state.out', to: '=y' }] } },
  });
}

test('a module for a runtime other than js (wasm is reserved) does not load', async () => {
  const { host } = makeHost({ codeRunner: runner(() => 1) });
  const r = await host.load(codeApp({ runtime: 'wasm' }), { principal: alice, instance: 'w' });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.error.code, 'resolution.failed');
});

test('a result that is not plain data fails with code.failed, undefined included', async () => {
  for (const [what, value] of [
    ['undefined', undefined],
    ['a function', () => 1],
    ['a non-finite number', Number.NaN],
    ['undefined inside', { a: undefined }],
    ['a class instance', new Date(0)],
  ] as const) {
    const { host } = makeHost({ codeRunner: runner(() => value) });
    const app = await loadOk(host, codeApp({}));
    const r = await app.invoke('go', {}, NONE);
    assert.equal(r.ok ? null : r.error.code, 'code.failed', what);
  }
  const { host } = makeHost({ codeRunner: runner(() => null) });
  const app = await loadOk(host, codeApp({}));
  assert.ok((await app.invoke('go', {}, NONE)).ok, 'null is data');
});

test('limits default to 100 ms and 32 MB, and the host caps what a module asks for', async () => {
  const seen: { timeMs?: number; memoryMb?: number }[] = [];
  const { host } = makeHost({ codeRunner: runner(() => 1, seen), callTimeoutMs: 5_000 });
  const plain = await loadOk(host, codeApp({}), alice, 'plain');
  assert.ok((await plain.invoke('go', {}, NONE)).ok);
  const greedy = await loadOk(host, codeApp({ limits: { timeMs: 3_600_000, memoryMb: 100_000 } }), alice, 'greedy');
  assert.ok((await greedy.invoke('go', {}, NONE)).ok);
  assert.deepEqual(seen, [{ timeMs: 100, memoryMb: 32 }, { timeMs: 5_000, memoryMb: 256 }]);
});

const meter = def(
  {
    state: {
      goal: { type: 'integer', scope: 'shared', initial: 0 },
      hits: { type: 'integer', scope: 'shared', initial: 0 },
    },
    rules: { over: { description: 'O.', when: { becomes: 'state.goal > 10' }, do: [{ set: 'state.hits', to: '=state.hits + 1' }] } },
    exports: { inputs: { goal: 'state.goal' }, state: ['goal', 'hits'] },
  },
  'com.example.meter',
);

function parentOf(extra: Record<string, unknown> = {}) {
  return def({
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { m: { id: 'com.example.meter', version: '^1.0.0' } } },
    parts: { first: { definition: 'm', with: { goal: '=state.cost' } }, second: { definition: 'm', with: { goal: '=state.cost * 0 - 1' } } },
    state: { cost: { type: 'any', scope: 'shared', initial: 50 } },
    actions: { setCost: { description: 'S.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.cost', to: '=input.v' }] } },
    ...extra,
  });
}

test('a driven input moves like any write: a becomes trigger already true at the first drive does not fire, a later edge does', async () => {
  const { host } = makeHost({ registry: testRegistry([meter]) });
  const app = await loadOk(host, parentOf());
  const first = () => state(app.parts['first']!);
  assert.equal(first()['goal'], 50);
  assert.equal(first()['hits'], 0, 'already true when first driven: no edge');
  await app.invoke('setCost', { v: 5 }, NONE);
  assert.equal(first()['hits'], 0);
  await app.invoke('setCost', { v: 20 }, NONE);
  assert.equal(first()['hits'], 1);
});

test('a driven value that does not conform is not written: the input keeps its value and the host reports state.invalidValue', async () => {
  const { host } = makeHost({ registry: testRegistry([meter]) });
  const app = await loadOk(host, parentOf());
  await app.invoke('setCost', { v: 'not a number' }, NONE);
  assert.equal(state(app.parts['first']!)['goal'], 50);
  assert.ok(app.diagnostics().some((d) => d.code === 'state.invalidValue' && /first/.test(d.message)));
});

test('one definition included under two names is two parts with isolated state', async () => {
  const { host } = makeHost({ registry: testRegistry([meter]) });
  const app = await loadOk(host, parentOf());
  assert.equal(state(app.parts['first']!)['goal'], 50);
  assert.equal(state(app.parts['second']!)['goal'], -1);
  await app.invoke('setCost', { v: 30 }, NONE);
  assert.equal(state(app.parts['first']!)['goal'], 30);
  assert.equal(state(app.parts['second']!)['goal'], -1);
});

test('each request has its own rate, also when the part\'s capability is mapped to the parent\'s', async () => {
  const lookup = new FakeProvider('com.example.lookup', 'org.openappdefinition.test:lookup', { get: () => 'v' });
  const reader = def(
    {
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, t: { id: 'org.openappdefinition.test', version: '^1.0.0' } } },
      capabilities: { look: { contract: 't:lookup', description: 'Look.' } },
      grants: { look: { capability: 'look', scopes: ['lookup.read'], reason: 'Look.', rate: { count: 1, per: 'P1D' } } },
      actions: { read: { description: 'R.', steps: [{ call: 'look.get', with: { key: 'k' } }] } },
      exports: { actions: ['read'] },
    },
    'com.example.reader',
  );
  const { host } = makeHost({ registry: testRegistry([reader]), providers: [lookup] });
  const app = await loadOk(
    host,
    def({
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, t: { id: 'org.openappdefinition.test', version: '^1.0.0' } }, definitions: { r: { id: 'com.example.reader', version: '^1.0.0' } } },
      parts: { inner: { definition: 'r', capabilities: { look: 'look' } } },
      capabilities: { look: { contract: 't:lookup', description: 'Look.' } },
      grants: { look: { capability: 'look', scopes: ['lookup.read'], reason: 'Look.', rate: { count: 1, per: 'P1D' } } },
      actions: { mine: { description: 'M.', steps: [{ call: 'look.get', with: { key: 'k' } }] }, theirs: { description: 'T.', steps: [{ run: 'inner.read' }] } },
    }),
  );
  assert.ok((await app.invoke('mine', {}, NONE)).ok);
  assert.ok((await app.invoke('theirs', {}, NONE)).ok, "the part's request has a use of its own");
  const again = await app.invoke('mine', {}, NONE);
  assert.equal(again.ok ? null : again.error.code, 'grant.rateLimited');
  const theirsAgain = await app.invoke('theirs', {}, NONE);
  assert.equal(theirsAgain.ok ? null : theirsAgain.error.code, 'grant.rateLimited');
  assert.equal(lookup.count('get'), 2);
});
