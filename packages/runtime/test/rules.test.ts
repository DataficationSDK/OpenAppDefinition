import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, alice, def, loadOk, makeHost, state } from './helpers.ts';

const ctx = { principal: alice, surface: null } as const;

test('becomes is edge-triggered on committed state, and initial fires once at load', async () => {
  const { host } = makeHost();
  const d = def({
    state: { n: { type: 'number', initial: 5 }, fired: { type: 'string[]', initial: [] } },
    actions: { set: { description: 'S.', input: { v: { type: 'number', description: 'v' } }, steps: [{ set: 'state.n', to: '=input.v' }, { set: 'state.n', to: '=input.v' }] } },
    rules: {
      high: { description: 'H.', when: { becomes: 'state.n >= 10' }, do: [{ append: 'state.fired', value: 'high' }] },
      low: { description: 'L.', when: { becomes: 'state.n < 10', initial: true }, do: [{ append: 'state.fired', value: 'low' }] },
      plain: { description: 'P.', when: { becomes: 'state.n == 5' }, do: [{ append: 'state.fired', value: 'five' }] },
    },
  });
  const app = await loadOk(host, d);
  assert.deepEqual(state(app)['fired'], ['low']);
  await app.invoke('set', { v: 12 }, ctx);
  await app.invoke('set', { v: 15 }, ctx);
  await app.invoke('set', { v: 3 }, ctx);
  await app.invoke('set', { v: 11 }, ctx);
  await app.settled();
  assert.deepEqual(state(app)['fired'], ['low', 'high', 'low', 'high']);
});

test('changes supplies previous and current; a failing if counts as false with a diagnostic', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { form: { type: { type: 'object', additionalProperties: true }, initial: { a: 1 } }, log: { type: 'any[]', initial: [] } },
      actions: { setA: { description: 'S.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.form.a', to: '=input.v' }, { set: 'state.form.b', to: 1 }] } },
      rules: {
        onA: { description: 'A.', when: { changes: 'state.form.a' }, do: [{ append: 'state.log', value: '=event' }] },
        broken: { description: 'B.', when: { changes: 'state.form.a' }, if: 'event.current.missing > 0', do: [{ append: 'state.log', value: 'never' }] },
      },
    }),
  );
  await app.invoke('setA', { v: 2 }, ctx);
  await app.invoke('setA', { v: 2 }, ctx);
  assert.deepEqual(state(app)['log'], [{ previous: 1, current: 2 }]);
  assert.ok(app.diagnostics().some((d) => d.pointer === '/rules/broken/if'));
});

test('event triggers: emit, action:name and flow:name', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { log: { type: 'any[]', initial: [] } },
      flows: { door: { description: 'Door.', initial: 'shut', states: { shut: { on: { open: { to: 'open' } } }, open: { on: { close: { to: 'shut' } } } } } },
      actions: {
        ping: { description: 'P.', input: { n: { type: 'number', description: 'n' } }, steps: [{ emit: 'pinged', with: '=input.n' }, { return: '=input.n + 1' }] },
        openDoor: { description: 'O.', steps: [{ send: 'open', to: 'door' }] },
      },
      rules: {
        onPing: { description: 'P.', when: { event: 'pinged' }, do: [{ append: 'state.log', value: '=["emit", event]' }] },
        onDone: { description: 'D.', when: { event: 'action:ping' }, do: [{ append: 'state.log', value: '=["done", event.output]' }] },
        onFlow: { description: 'F.', when: { event: 'flow:door' }, do: [{ append: 'state.log', value: '=["flow", event.from, event.to, event.event]' }] },
      },
    }),
  );
  await app.invoke('ping', { n: 1 }, ctx);
  await app.invoke('openDoor', {}, ctx);
  assert.deepEqual(state(app)['log'], [['emit', 1], ['done', 2], ['flow', 'shut', 'open', 'open']]);
});

test('cascades deeper than 16 levels fail the originating action and discard its writes', async () => {
  const { host } = makeHost();
  const rules: Record<string, unknown> = {};
  const app = await loadOk(
    host,
    def({
      state: { n: { type: 'number', initial: 0 }, limit: { type: 'number', initial: 100 } },
      actions: { start: { description: 'S.', input: { limit: { type: 'number', description: 'l' } }, steps: [{ set: 'state.limit', to: '=input.limit' }, { set: 'state.n', to: 1 }] } },
      rules: { ...rules, chain: { description: 'C.', when: { changes: 'state.n' }, if: 'state.n < state.limit', do: [{ set: 'state.n', to: '=state.n + 1' }] } },
    }),
  );
  const ok = await app.invoke('start', { limit: 10 }, ctx);
  assert.ok(ok.ok);
  assert.equal(state(app)['n'], 10);
  const r = await app.invoke('start', { limit: 100 }, ctx);
  assert.equal(r.ok ? null : r.error.code, 'rule.cascade');
  assert.equal(state(app)['n'], 10);
  assert.equal(state(app)['limit'], 10);
  const exactly = await app.invoke('start', { limit: 17 }, ctx);
  assert.ok(exactly.ok, 'sixteen levels of rules are allowed');
  assert.equal(state(app)['n'], 17);
});

test('every timers run only while a surface is open or a background grant is held', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { ticks: { type: 'number', initial: 0 } },
      rules: { tick: { description: 'T.', when: { every: 'PT1S' }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
    }),
  );
  await advance(clock, app, 5000);
  assert.equal(state(app)['ticks'], 0);
  await app.open('visual');
  await advance(clock, app, 3000);
  assert.equal(state(app)['ticks'], 3);
  await app.close('visual');
  await advance(clock, app, 3000);
  assert.equal(state(app)['ticks'], 3);

  const ticker = new FakeProvider('com.example.ticker', 'org.openappdefinition.test:ticker', { ping: () => 'pong' });
  const { host: h2, clock: c2 } = makeHost({ providers: [ticker] });
  const bg = await loadOk(
    h2,
    def({
      capabilities: { bg: { contract: 't:ticker', description: 'Background.' } },
      grants: { run: { capability: 'bg', scopes: ['ticker.run'], reason: 'Run unattended.', duration: 'PT10S' } },
      state: { ticks: { type: 'number', initial: 0 } },
      rules: { tick: { description: 'T.', when: { every: 'PT1S' }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
    }),
  );
  await advance(c2, bg, 5000);
  assert.equal(state(bg)['ticks'], 5);
  await advance(c2, bg, 20_000);
  assert.ok((state(bg)['ticks'] as number) <= 10, 'timers stop when the background grant expires');
});

test('lifecycle rules: install once per instance, open and close', async () => {
  const { host } = makeHost();
  const d = def({
    state: { log: { type: 'string[]', initial: [], scope: 'shared' } },
    rules: {
      i: { description: 'I.', when: { lifecycle: 'install' }, do: [{ append: 'state.log', value: 'install' }] },
      o: { description: 'O.', when: { lifecycle: 'open' }, do: [{ append: 'state.log', value: 'open' }] },
      c: { description: 'C.', when: { lifecycle: 'close' }, do: [{ append: 'state.log', value: 'close' }] },
    },
  });
  const app = await loadOk(host, d, alice, 'life');
  await app.open('visual');
  await app.open('agent');
  await app.close('visual');
  await app.close('agent');
  await app.settled();
  await app.dispose();
  const again = await loadOk(host, d, alice, 'life');
  assert.deepEqual(state(again)['log'], ['install', 'open', 'close']);
});

test('the audit cause chain leads from a rule-triggered capability call back to the invocation', async () => {
  const notify = new FakeProvider('com.example.notify', 'org.openappdefinition.core:notify', { send: () => 'n1' }, '0.1.0');
  const { host } = makeHost({ providers: [notify] });
  const app = await loadOk(
    host,
    def({
      capabilities: { notify: { contract: 'core:notify', description: 'Tell you.' } },
      grants: { tell: { capability: 'notify', scopes: ['notify.self'], reason: 'Tell you.' } },
      state: { saved: { type: 'number', initial: 0 } },
      actions: { save: { description: 'S.', input: { v: { type: 'number', description: 'v' } }, steps: [{ set: 'state.saved', to: '=state.saved + input.v' }] } },
      rules: { goal: { description: 'G.', when: { becomes: 'state.saved >= 100' }, do: [{ call: 'notify.send', with: { title: 'Goal reached' } }] } },
    }),
  );
  const r = await app.invoke('save', { v: 150 }, ctx);
  assert.ok(r.ok);
  const op = host.audit.query({ kind: 'operation' })[0]!;
  const chain = host.audit.why(op.id).map((e) => [e.kind, ((e as { data?: Record<string, unknown> }).data ?? {})['phase'] ?? ((e as { data?: Record<string, unknown> }).data ?? {})['rule'] ?? null]);
  assert.deepEqual(chain, [['action', 'invoke'], ['state', null], ['rule', 'fire'], ['operation', null]]);
  assert.equal(host.audit.why(r.record)[0]!.id, host.audit.why(op.id)[0]!.id, 'the result record and the call share the invocation as root');
  assert.equal(notify.calls[0]!.principal.kind, 'app', 'rules act as the app on behalf of the user');
  assert.equal(notify.calls[0]!.principal.onBehalfOf?.id, 'alice');
});
