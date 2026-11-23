import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, agentFor, alice, bob, def, loadOk, makeHost, state } from './helpers.ts';
import type { App } from '../src/index.ts';

const ctx = { surface: null } as const;

function err(r: Awaited<ReturnType<App['invoke']>>): string | undefined {
  return r.ok ? undefined : r.error.code;
}

const lookupDef = (body: Record<string, unknown>) =>
  def({
    capabilities: { kv: { contract: 't:lookup', description: 'Values.' } },
    grants: { kvAll: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Use values.' } },
    ...body,
  });

test('input is validated and defaults are applied', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { last: { type: 'any' } },
      actions: {
        log: {
          description: 'Log.',
          input: { amount: { type: 'number', description: 'A.' }, kind: { type: 'string', description: 'K.', default: 'deposit' }, memo: { type: 'string', description: 'M.', required: false } },
          steps: [{ set: 'state.last', to: '=input' }],
        },
      },
    }),
  );
  assert.equal(err(await app.invoke('log', {}, ctx)), 'action.invalidInput');
  assert.equal(err(await app.invoke('log', { amount: 'x' }, ctx)), 'action.invalidInput');
  assert.equal(err(await app.invoke('log', { amount: 1, extra: 1 }, ctx)), 'action.invalidInput');
  const ok = await app.invoke('log', { amount: 5 }, ctx);
  assert.ok(ok.ok);
  assert.deepEqual(state(app)['last'], { amount: 5, kind: 'deposit' });
});

test('every write step kind, with nested paths and type checks', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      types: { Item: { type: 'object', properties: { id: { type: 'string' }, n: { type: 'number' }, done: { type: 'boolean' } }, required: ['id', 'n'] } },
      state: {
        items: { type: 'Item[]', initial: [] },
        form: { type: { type: 'object', additionalProperties: true }, initial: {} },
        count: { type: 'integer', initial: 0 },
      },
      actions: {
        run: {
          description: 'Run every write.',
          steps: [
            { append: 'state.items', value: { id: 'a', n: 1 } },
            { append: 'state.items', value: { id: 'b', n: 2 } },
            { append: 'state.items', value: { id: 'c', n: 3 } },
            { remove: 'state.items', where: "item.id == 'b'" },
            { patch: 'state.items', where: 'item.n > 2', with: { done: true } },
            { set: 'state.form.address.city', to: 'Paris' },
            { patch: 'state.form', with: { name: 'Ada' } },
            { set: 'state.count', to: '=size(state.items)' },
          ],
        },
        badType: { description: 'Bad.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.count', to: '=input.v' }] },
        badPath: { description: 'Bad.', steps: [{ set: 'state.count', to: 1 }, { set: 'state.form.name.first', to: 'x' }] },
      },
    }),
  );
  assert.ok((await app.invoke('run', {}, ctx)).ok);
  const s = state(app);
  assert.deepEqual(s['items'], [{ id: 'a', n: 1 }, { id: 'c', n: 3, done: true }]);
  assert.deepEqual(s['form'], { address: { city: 'Paris' }, name: 'Ada' });
  assert.equal(s['count'], 2);
  assert.equal(err(await app.invoke('badType', { v: 1.5 }, ctx)), 'state.invalidValue');
  assert.equal(err(await app.invoke('badPath', {}, ctx)), 'state.invalidValue');
  assert.equal(state(app)['count'], 2, 'a failed action commits nothing');
});

test('allow guards, failing guards count as false, return and output', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { n: { type: 'number', initial: 1 } },
      actions: {
        guarded: { description: 'G.', input: { x: { type: 'number', description: 'x' } }, allow: 'input.x > state.n', output: 'number', steps: [{ return: '=input.x * 2' }] },
        broken: { description: 'B.', allow: 'state.n / 0 > 1', steps: [] },
        wrongOutput: { description: 'W.', input: { v: { type: 'any', description: 'v' } }, output: 'string', steps: [{ return: '=input.v' }] },
      },
    }),
  );
  const r = await app.invoke('guarded', { x: 3 }, ctx);
  assert.deepEqual(r.ok && r.output, 6);
  assert.equal(err(await app.invoke('guarded', { x: 0 }, ctx)), 'action.forbidden');
  assert.equal(err(await app.invoke('broken', {}, ctx)), 'action.forbidden');
  assert.ok(app.diagnostics().some((d) => d.code === 'expression.error'));
  assert.equal(err(await app.invoke('wrongOutput', { v: 5 }, ctx)), 'action.failed');
  assert.equal(err(await app.invoke('nope', {}, ctx)), 'action.forbidden');
});

test('a failed action discards its writes; capability calls it made stay in the audit log', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => true });
  const { host } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    lookupDef({
      state: { n: { type: 'number', initial: 0 } },
      actions: {
        work: {
          description: 'W.',
          steps: [
            { set: 'state.n', to: 1 },
            { call: 'kv.put', with: { key: 'a', value: '=state.n' } },
            { fail: 'budget.exceeded', message: '=`n is ${state.n}`' },
          ],
        },
      },
    }),
  );
  const r = await app.invoke('work', {}, ctx);
  assert.deepEqual(!r.ok && r.error, { code: 'budget.exceeded', message: 'n is 1', by: 'app' });
  assert.equal(state(app)['n'], 0);
  assert.equal(kv.count('put'), 1);
  assert.deepEqual(kv.calls[0]!.input, { key: 'a', value: 1 }, 'steps see their own pending writes');
  const ops = host.audit.query({ kind: 'operation' });
  assert.equal(ops.length, 1);
  assert.equal(ops[0]!.outcome, 'ok');
  const chain = host.audit.why(r.record);
  assert.equal(chain[0]!.kind, 'action');
});

test('onError catches call, run and code failures and sees error', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { get: () => { throw new Error('down'); } });
  const { host } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    lookupDef({
      state: { log: { type: 'string[]', initial: [] }, n: { type: 'number', initial: 0 } },
      code: { twice: { description: 'Twice.', runtime: 'js', input: { x: { type: 'number' } }, output: 'number', source: 'export default ({x}) => x * 2' } },
      grants: {
        kvAll: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Use values.' },
        twice: { code: 'twice', reason: 'Doubles.' },
      },
      actions: {
        inner: { description: 'I.', internal: true, steps: [{ set: 'state.n', to: 99 }, { fail: 'inner.broke', message: 'no' }] },
        outer: {
          description: 'O.',
          steps: [
            { call: 'kv.get', with: { key: 'a' }, as: 'v', onError: [{ append: 'state.log', value: '=error.code' }] },
            { append: 'state.log', value: '=`v=${v}`' },
            { run: 'inner', onError: [{ append: 'state.log', value: '=error.code' }] },
            { code: 'twice', with: { x: 2 }, onError: [{ append: 'state.log', value: '=error.code' }] },
          ],
        },
      },
    }),
  );
  const r = await app.invoke('outer', {}, ctx);
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(state(app)['log'], ['capability.failed', 'v=null', 'inner.broke', 'code.unsupported']);
  assert.equal(state(app)['n'], 0, 'writes of a failed nested run are discarded');
});

test('if, each with and without as, emit and locals', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { out: { type: 'any[]', initial: [] } },
      actions: {
        go: {
          description: 'G.',
          input: { xs: { type: 'number[]', description: 'xs' } },
          steps: [
            { each: 'input.xs', do: [{ if: 'item % 2 == 0', then: [{ append: 'state.out', value: '=[index, item]' }], else: [{ append: 'state.out', value: 'odd' }] }] },
            { each: 'input.xs', as: 'x', do: [{ append: 'state.out', value: '=x * 10' }] },
            { emit: 'done', with: { count: '=size(state.out)' } },
            { if: 'size(input.xs) > 100', then: [{ return: 'big' }] },
            { return: '=size(state.out)' },
          ],
        },
      },
      rules: { onDone: { description: 'D.', when: { event: 'done' }, do: [{ append: 'state.out', value: '=event.count' }] } },
    }),
  );
  const events: unknown[] = [];
  app.onEvent((e) => events.push(e));
  const r = await app.invoke('go', { xs: [1, 2] }, ctx);
  assert.deepEqual(r.ok && r.output, 4);
  assert.deepEqual(state(app)['out'], ['odd', [1, 2], 10, 20, 4]);
  assert.deepEqual(events, [
    { name: 'done', payload: { count: 4 } },
    { name: 'action:go', payload: { input: { xs: [1, 2] }, output: 4 } },
  ]);
});

test('random, uuid and env.now come from the injected sources and env.now is fixed for an action', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { r: { type: 'any', initial: null } },
      actions: { roll: { description: 'R.', steps: [{ set: 'state.r', to: { n: '=random()', id: '=uuid()', t1: '=env.now' } }, { set: 'state.r.t2', to: '=env.now' }] } },
    }),
  );
  clock.advance(1500);
  await app.invoke('roll', {}, ctx);
  const r = state(app)['r'] as Record<string, unknown>;
  assert.equal(typeof r['n'], 'number');
  assert.match(String(r['id']), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(r['t1'], '2026-03-02T09:00:01.500Z');
  assert.equal(r['t1'], r['t2']);
});

test('nested run passes only with, part of the same transaction, and an action cannot be reached when internal', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { a: { type: 'number', initial: 0 }, b: { type: 'number', initial: 0 } },
      actions: {
        addB: { description: 'B.', internal: true, input: { by: { type: 'number', description: 'by' } }, output: 'number', steps: [{ set: 'state.b', to: '=state.b + input.by' }, { return: '=state.b' }] },
        both: {
          description: 'Both.',
          steps: [{ set: 'state.a', to: 1 }, { run: 'addB', with: { by: '=state.a + 1' }, as: 'b' }, { set: 'state.a', to: '=b * 10' }],
        },
      },
    }),
  );
  assert.ok((await app.invoke('both', {}, ctx)).ok);
  assert.equal(state(app)['a'], 20);
  assert.equal(state(app)['b'], 2);
  assert.equal(err(await app.invoke('addB', { by: 1 }, ctx)), 'action.forbidden');
});

test('confirm: an agent never confirms for itself; its person is asked, and a refusal stops the action', async () => {
  const { host } = makeHost();
  const d = def({
    state: { paid: { type: 'boolean', initial: false } },
    actions: { pay: { description: 'Pay.', confirm: true, steps: [{ set: 'state.paid', to: true }] } },
    surfaces: { agent: {} },
  });
  const app = await loadOk(host, d, alice, 'pay');
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, { actions: ['pay'], resources: [] }).ok);
  const ag = await loadOk(host, d, agent, 'pay');
  // Nobody to ask: declined. The agent's own callback is never asked.
  const own: unknown[] = [];
  assert.equal(err(await ag.invoke('pay', {}, { surface: 'agent', confirm: async (p) => (own.push(p), true) })), 'action.declined');
  assert.deepEqual(own, []);
  // Alice's session registers how she is asked; she says no, then yes.
  let answer = false;
  const prompts: unknown[] = [];
  const off = app.onConfirm(async (p) => (prompts.push(p), answer));
  assert.equal(err(await ag.invoke('pay', {}, { surface: 'agent' })), 'action.declined');
  assert.equal(state(app)['paid'], false);
  answer = true;
  const ok = await ag.invoke('pay', {}, { surface: 'agent' });
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.deepEqual(prompts[1], { action: 'pay', part: [], description: 'Pay.', input: {}, principal: agent });
  off();
  assert.equal(err(await ag.invoke('pay', {}, { surface: 'agent' })), 'action.declined', 'with the handler removed nobody is asked');
});

test('access: a principal needs an access grant; an agent only what was delegated to it', async () => {
  const { host } = makeHost();
  const d = def({
    state: { n: { type: 'number', scope: 'shared', initial: 0 } },
    actions: {
      inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
      reset: { description: 'R.', steps: [{ set: 'state.n', to: 0 }] },
    },
    surfaces: { agent: { tools: { exclude: ['reset'] } } },
  });
  const app = await loadOk(host, d, alice, 'acc');
  // A member's access covers only what host policy gave them.
  host.admit(app.ref, bob, { actions: ['reset'] });
  const b = await loadOk(host, d, bob, 'acc');
  // Not covered by the caller's access: refused as an action that does not exist is.
  const notCovered = await b.invoke('inc', {}, { surface: null });
  assert.deepEqual(!notCovered.ok && notCovered.error, { code: 'action.forbidden', message: 'this action is not available', by: 'host' });
  const unknown = await b.invoke('nope', {}, { surface: null });
  assert.deepEqual(!unknown.ok && unknown.error, !notCovered.ok && notCovered.error);
  const agent = agentFor(alice);
  // An agent with no access cannot open a session at all.
  const none = await host.load(d, { principal: agent, instance: 'acc' });
  assert.equal(!none.ok && none.error.code, 'instance.forbidden');
  const delegated = app.delegate(agent, { actions: ['inc'], resources: ['n'] });
  assert.ok(delegated.ok);
  const ag = await loadOk(host, d, agent, 'acc');
  assert.ok((await ag.invoke('inc', {}, { surface: 'agent' })).ok);
  assert.equal(err(await ag.invoke('reset', {}, { surface: 'agent' })), 'action.forbidden');
  assert.equal(err(await ag.invoke('reset', {}, { surface: null })), 'action.forbidden', 'an agent is held to the agent surface whatever surface it names');
  assert.deepEqual(ag.read('n'), { ok: true, value: 1 });
  assert.ok(app.undelegate(agent).ok);
  // Access taken away ends the agent's session at once: it can do and read nothing more.
  assert.equal(err(await ag.invoke('inc', {}, { surface: 'agent' })), 'grant.denied');
  assert.equal(ag.read('n').ok, false);
  assert.deepEqual(ag.snapshot().state, {});
});

test('actions run one at a time in arrival order, and rules run after commit and before the next action', async () => {
  let release: () => void = () => {};
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', {
    get: (i) => (i['key'] === 'slow' ? new Promise((r) => (release = () => r('slow'))) : i['key']),
  });
  const { host } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    lookupDef({
      state: { log: { type: 'string[]', initial: [] } },
      actions: {
        step: { description: 'S.', input: { key: { type: 'string', description: 'k' } }, steps: [{ call: 'kv.get', with: { key: '=input.key' }, as: 'v' }, { append: 'state.log', value: '=v' }] },
      },
      rules: { follow: { description: 'F.', when: { changes: 'state.log' }, if: "last(event.current) == 'slow'", do: [{ append: 'state.log', value: 'rule' }] } },
    }),
  );
  const first = app.invoke('step', { key: 'slow' }, ctx);
  const second = app.invoke('step', { key: 'fast' }, ctx);
  await new Promise((r) => setImmediate(r));
  release();
  await Promise.all([first, second]);
  assert.deepEqual(state(app)['log'], ['slow', 'rule', 'fast']);
});

test('the step limit bounds hostile loops and cannot be caught', async () => {
  const { host } = makeHost({ maxSteps: 500 });
  const app = await loadOk(
    host,
    def({
      state: { n: { type: 'number', initial: 0 } },
      actions: {
        inner: { description: 'I.', internal: true, steps: [{ each: 'range(1000)', do: [{ set: 'state.n', to: '=state.n + 1' }] }] },
        loop: { description: 'L.', steps: [{ run: 'inner', onError: [{ set: 'state.n', to: -1 }] }] },
      },
    }),
  );
  const r = await app.invoke('loop', {}, ctx);
  assert.equal(err(r), 'action.failed');
  assert.equal(state(app)['n'], 0);
});
