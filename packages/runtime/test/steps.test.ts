/**
 * Steps (core.md section 8.1): `let`, `indexAs`, failures with `onError`
 * and `orElse`, `refresh`, `return` and `output`, the elements in `remove`
 * and `patch`, and paths that select a list element.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, FakeProvider, TEST, alice, bob, def, loadOk, makeHost, openSession, state, testRegistry } from './helpers.ts';

const NONE = { surface: null } as const;

function kvApp(body: Record<string, unknown>) {
  return def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Store.' } },
    ...body,
  });
}

test('let binds a name for the steps after it; indexAs names the position and keeps an outer index', async () => {
  const { host } = makeHost();
  const a = await loadOk(
    host,
    def({
      state: { out: { type: 'any', initial: [] } },
      actions: {
        go: {
          description: 'G.',
          steps: [
            { let: 'id', to: '=uuid()' },
            { let: 'twice', to: '=[id, id]' },
            { each: '[10, 20]', as: 'outer', indexAs: 'i', do: [{ each: '["a", "b"]', indexAs: 'j', do: [{ append: 'state.out', value: '=[i, j, item, outer]' }] }] },
            { set: 'state.out', to: '=state.out + [twice[0] == twice[1]]' },
          ],
        },
      },
    }),
  );
  assert.ok((await a.invoke('go', {}, NONE)).ok);
  assert.deepEqual(state(a)['out'], [[0, 0, 'a', 10], [0, 1, 'b', 10], [1, 0, 'a', 20], [1, 1, 'b', 20], true]);
});

test('a let chain cannot build a value beyond the copy limits however its values refer to each other', async () => {
  const { host } = makeHost();
  const steps: unknown[] = [{ let: 'v0', to: '=[1, 1]' }];
  for (let i = 1; i <= 30; i++) steps.push({ let: `v${i}`, to: `=[v${i - 1}, v${i - 1}]` });
  const a = await loadOk(host, def({ state: { n: { type: 'integer', initial: 0 } }, actions: { grow: { description: 'G.', steps: [...steps, { set: 'state.n', to: 1 }] } } }));
  const r = await a.invoke('grow', {}, NONE);
  assert.equal(!r.ok && r.error.code, 'action.failed');
  assert.match(!r.ok ? r.error.message : '', /too large/);
  assert.equal(state(a)['n'], 0);
});

test('a handled failure runs onError, then binds orElse with error in scope, then the next step; the writes of a failed run are discarded and the caller\'s kept', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { get: () => { throw new Error('down'); }, put: () => true });
  const { host } = makeHost({ providers: [kv] });
  const a = await loadOk(
    host,
    kvApp({
      state: { trail: { type: 'string[]', initial: [] }, got: { type: 'any', initial: null } },
      actions: {
        inner: { description: 'I.', steps: [{ append: 'state.trail', value: 'inner wrote' }, { fail: 'app.nope', message: 'inner failed' }] },
        go: {
          description: 'G.',
          steps: [
            { append: 'state.trail', value: 'before' },
            { run: 'inner', as: 'r', onError: [{ append: 'state.trail', value: '=`onError ${error.code}`' }], orElse: '=`else ${error.message}`' },
            { append: 'state.trail', value: '=r' },
            { call: 'kv.get', with: { key: 'k' }, as: 'v', orElse: '=error.code' },
            { set: 'state.got', to: '=v' },
            { call: 'kv.get', with: { key: 'k' }, as: 'w', onError: [] },
            { append: 'state.trail', value: '=`w is ${w}`' },
          ],
        },
        badHandler: { description: 'B.', steps: [{ call: 'kv.get', with: { key: 'k' }, onError: [{ fail: 'app.again', message: 'in onError' }] }, { append: 'state.trail', value: 'never' }] },
        unhandled: { description: 'U.', steps: [{ append: 'state.trail', value: 'lost' }, { call: 'kv.get', with: { key: 'k' } }] },
      },
    }),
  );
  const r = await a.invoke('go', {}, NONE);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(state(a)['trail'], ['before', 'onError app.nope', 'else inner failed', 'w is null']);
  assert.equal(state(a)['got'], 'capability.failed');
  const bad = await a.invoke('badHandler', {}, NONE);
  assert.deepEqual(!bad.ok && bad.error, { code: 'app.again', message: 'in onError', by: 'app' }, 'a failure inside onError fails the action');
  const lost = await a.invoke('unhandled', {}, NONE);
  assert.equal(!lost.ok && lost.error.code, 'capability.failed');
  assert.equal((state(a)['trail'] as string[]).length, 4, 'nothing a failed action wrote remains');
});

test('return ends the action from any depth, and the output is checked only when a return ran', async () => {
  const { host } = makeHost();
  const a = await loadOk(
    host,
    def({
      state: { n: { type: 'integer', initial: 0 } },
      actions: {
        find: { description: 'F.', output: 'integer', steps: [{ each: '[1, 2, 3]', do: [{ if: 'item == 2', then: [{ return: '=item * 10' }] }, { set: 'state.n', to: '=item' }] }, { set: 'state.n', to: 99 }] },
        none: { description: 'N.', output: 'integer', steps: [] },
        wrong: { description: 'W.', output: 'integer', input: { v: { type: 'any', description: 'v' } }, steps: [{ return: '=input.v' }] },
      },
    }),
  );
  const f = await a.invoke('find', {}, NONE);
  assert.equal(f.ok && f.output, 20);
  assert.equal(state(a)['n'], 1);
  const n = await a.invoke('none', {}, NONE);
  assert.equal(n.ok && n.output, null);
  assert.equal((await a.invoke('wrong', { v: 'x' }, NONE)).ok, false);
  assert.ok((await a.invoke('wrong', { v: 3 }, NONE)).ok);
});

test('refresh asks for the acting person\'s sourced value to be read again, without waiting', async () => {
  let n = 0;
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { get: (_i, c) => `${c.person?.id}:${++n}` });
  const { host } = makeHost({ providers: [kv] });
  const d = kvApp({
    state: { src: { type: 'any', source: { call: 'kv.get', with: { key: 'k' }, refresh: { on: ['open'] } } } },
    actions: { again: { description: 'A.', steps: [{ refresh: 'state.src' }] } },
  });
  const a = await loadOk(host, d, alice, 'r');
  const b = await openSession(host, a, bob);
  await a.open('visual');
  await b.open('visual');
  await a.settled();
  const bobs = state(b)['src'];
  assert.ok((await a.invoke('again', {}, NONE)).ok);
  await a.settled();
  assert.equal(state(a)['src'], 'alice:3');
  assert.equal(state(b)['src'], bobs, 'only the acting person\'s value is read again');
});

test('remove and patch see the element under test as item and index, which hide outer names', async () => {
  const { host } = makeHost();
  const a = await loadOk(
    host,
    def({
      state: { players: { type: 'any', initial: [{ id: 'a', score: 1 }, { id: 'b', score: 5 }, { id: 'c', score: 9 }] } },
      actions: {
        bump: { description: 'B.', steps: [{ each: '["b"]', do: [{ patch: 'state.players', where: 'item.id == "b" || index == 0', with: { score: '=item.score + index' } }] }] },
        drop: { description: 'D.', steps: [{ remove: 'state.players', where: 'index == 2' }] },
      },
    }),
  );
  assert.ok((await a.invoke('bump', {}, NONE)).ok);
  assert.deepEqual(state(a)['players'], [{ id: 'a', score: 1 }, { id: 'b', score: 6 }, { id: 'c', score: 9 }]);
  assert.ok((await a.invoke('drop', {}, NONE)).ok);
  assert.deepEqual((state(a)['players'] as { id: string }[]).map((p) => p.id), ['a', 'b']);
});

const keyed = () =>
  def({
    state: {
      lists: {
        type: 'any',
        initial: [
          { id: 'x', items: [{ key: 'k1', done: false }, { key: 'k2', done: false }] },
          { id: 'y', items: [{ key: 'k1', done: false }] },
        ],
      },
      n: { type: 'integer', initial: 0 },
    },
    actions: {
      tick: {
        description: 'T.',
        input: { list: { type: 'string', description: 'l' }, item: { type: 'string', description: 'i' } },
        steps: [{ set: 'state.lists[id=input.list].items[key=input.item].done', to: true }],
      },
      add: { description: 'A.', input: { list: { type: 'string', description: 'l' } }, steps: [{ append: 'state.lists[id=input.list].items', value: { key: '=`k${size(state.lists)}`', done: false } }] },
      mark: { description: 'M.', input: { list: { type: 'string', description: 'l' } }, steps: [{ patch: 'state.lists[id=input.list]', with: { seen: true } }] },
      clear: { description: 'C.', input: { list: { type: 'string', description: 'l' } }, steps: [{ remove: 'state.lists[id=input.list].items', where: 'item.done' }] },
      deep: { description: 'D.', steps: [{ set: 'state.n', to: 1 }, { set: 'state.lists[id="zz"].items', to: [] }] },
    },
  });

test('a path selects a list element by a field, through nested selectors, in set, append, patch and remove', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, keyed());
  assert.ok((await a.invoke('tick', { list: 'x', item: 'k2' }, NONE)).ok);
  assert.ok((await a.invoke('add', { list: 'y' }, NONE)).ok);
  assert.ok((await a.invoke('mark', { list: 'y' }, NONE)).ok);
  assert.ok((await a.invoke('clear', { list: 'x' }, NONE)).ok);
  assert.deepEqual(state(a)['lists'], [
    { id: 'x', items: [{ key: 'k1', done: false }] },
    { id: 'y', items: [{ key: 'k1', done: false }, { key: 'k2', done: false }], seen: true },
  ]);
  // A selector that matches nothing fails the write with state.noElement, and the action writes nothing.
  const none = await a.invoke('tick', { list: 'x', item: 'k9' }, NONE);
  assert.equal(!none.ok && none.error.code, 'state.noElement');
  const deep = await a.invoke('deep', {}, NONE);
  assert.equal(!deep.ok && deep.error.code, 'state.noElement');
  assert.equal(state(a)['n'], 0);
});

test('a write through a selector is linear in the list: a long list is written element by element in bounded work', async () => {
  const { host } = makeHost();
  const size = 20_000;
  const a = await loadOk(
    host,
    def({
      state: { rows: { type: 'any', initial: Array.from({ length: size }, (_, i) => ({ id: i, v: 0 })) } },
      actions: {
        touch: { description: 'T.', input: { id: { type: 'integer', description: 'i' } }, steps: [{ set: 'state.rows[id=input.id].v', to: 1 }] },
      },
    }),
  );
  const started = Date.now();
  for (const id of [0, size / 2, size - 1]) assert.ok((await a.invoke('touch', { id }, NONE)).ok);
  // A blow-up check only: the three writes take a few milliseconds on a quiet machine.
  assert.ok(Date.now() - started < 10_000);
  const rows = state(a)['rows'] as { v: number }[];
  assert.equal(rows.filter((r) => r.v === 1).length, 3);
});

test('each with indexAs leaves index as it was, and each with as leaves item as it was', async () => {
  const { host } = makeHost();
  const a = await loadOk(
    host,
    def({
      state: { out: { type: 'any', initial: [] } },
      actions: {
        go: {
          description: 'G.',
          steps: [
            { each: '[10, 20]', do: [{ each: '["a", "b"]', indexAs: 'j', as: 'x', do: [{ append: 'state.out', value: '=[index, item, j, x]' }] }] },
          ],
        },
      },
    }),
  );
  const r = await a.invoke('go', {}, NONE);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(state(a)['out'], [[0, 10, 0, 'a'], [0, 10, 1, 'b'], [1, 20, 0, 'a'], [1, 20, 1, 'b']]);
});

test('a return inside onError returns from the action; onError runs before orElse is evaluated', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => { throw new Error('down'); } });
  const { host } = makeHost({ providers: [kv] });
  const a = await loadOk(
    host,
    kvApp({
      state: { n: { type: 'integer', initial: 0 }, seen: { type: 'any', initial: null }, after: { type: 'boolean', initial: false } },
      actions: {
        // The orElse would fail if it were evaluated: it never is, because onError returned first.
        early: { description: 'E.', steps: [{ call: 'kv.put', with: { key: 'k' }, onError: [{ return: '="handled"' }], orElse: '=1 / 0', as: 'v' }, { set: 'state.after', to: true }] },
        order: { description: 'O.', steps: [{ call: 'kv.put', with: { key: 'k' }, onError: [{ set: 'state.n', to: 7 }], orElse: '=state.n', as: 'v' }, { set: 'state.seen', to: '=v' }] },
      },
    }),
  );
  const r = await a.invoke('early', {}, NONE);
  assert.ok(r.ok && r.output === 'handled', JSON.stringify(r));
  assert.equal(state(a)['after'], false, 'the steps after the failed call did not run');
  assert.ok((await a.invoke('order', {}, NONE)).ok);
  assert.equal(state(a)['seen'], 7, 'orElse saw what onError wrote');
});

test('running more than maxSteps is not a failure onError or orElse handles', async () => {
  const { host } = makeHost({ maxSteps: 50 });
  const a = await loadOk(
    host,
    def({
      state: { handled: { type: 'boolean', initial: false } },
      actions: {
        spin: { description: 'S.', steps: [{ each: 'range(100)', do: [{ let: 'x', to: '=item' }] }] },
        guard: { description: 'G.', steps: [{ run: 'spin', onError: [{ set: 'state.handled', to: true }], orElse: '=null' }] },
      },
    }),
  );
  const r = await a.invoke('guard', {}, NONE);
  assert.equal(!r.ok && r.error.code, 'action.failed');
  assert.match(!r.ok ? r.error.message : '', /more than 50 steps/);
  assert.equal(state(a)['handled'], false);
});

test('a part cannot write an input its parent drives, at the input or below it', async () => {
  const part = def(
    {
      state: { config: { type: 'any', initial: { goal: 0, note: '' } } },
      actions: {
        setGoal: { description: 'S.', steps: [{ set: 'state.config.goal', to: 5 }] },
        setNote: { description: 'N.', steps: [{ set: 'state.config.note', to: 'mine' }] },
      },
      exports: { inputs: { goal: 'state.config.goal' }, actions: ['setGoal', 'setNote'] },
    },
    'com.example.drivenpart',
  );
  const parent = def({
    uses: { catalogs: { core: CORE, t: TEST }, definitions: { dp: { id: 'com.example.drivenpart', version: '^1.0.0' } } },
    state: { target: { type: 'integer', initial: 3 } },
    parts: { p: { definition: 'dp', with: { goal: '=state.target' } } },
  });
  const { host } = makeHost({ registry: testRegistry([part]) });
  const a = await loadOk(host, parent, alice, 'driven');
  const r = await a.parts['p']!.invoke('setGoal', {}, NONE);
  assert.equal(!r.ok && r.error.code, 'state.readonly');
  assert.ok((await a.parts['p']!.invoke('setNote', {}, NONE)).ok, 'a name beside the input is the part\'s own');
  assert.deepEqual(state(a.parts['p']!)['config'], { goal: 3, note: 'mine' });
});
