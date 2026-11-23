import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, alice, def, loadOk, makeHost, state } from './helpers.ts';
import type { App } from '../src/index.ts';

const ctx = { surface: null } as const;
const code = (r: Awaited<ReturnType<App['invoke']>>) => (r.ok ? 'ok' : r.error.code);

test('singleton flow: order of exit, do, state change and enter in one transaction; final; noTransition', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { log: { type: 'string[]', initial: [] } },
      flows: {
        order: {
          description: 'Order.',
          initial: 'cart',
          states: {
            cart: {
              exit: [{ append: 'state.log', value: '=`exit ${flows.order.state}`' }],
              on: { pay: { to: 'paid', do: [{ append: 'state.log', value: '=`do ${flows.order.state} ${event.amount}`' }] } },
            },
            paid: { enter: [{ append: 'state.log', value: '=`enter ${flows.order.state}`' }], on: { ship: { to: 'done', do: [{ fail: 'ship.failed', message: 'no truck' }] } } },
            done: { final: true },
          },
        },
      },
      actions: {
        pay: { description: 'P.', steps: [{ send: 'pay', to: 'order', with: { amount: 3 } }] },
        ship: { description: 'S.', steps: [{ send: 'ship', to: 'order' }] },
        bogus: { description: 'B.', steps: [{ send: 'pay', to: 'order' }] },
      },
    }),
  );
  assert.equal(app.snapshot().flows['order'] && (app.snapshot().flows['order'] as { state: string }).state, 'cart');
  assert.equal(code(await app.invoke('pay', {}, ctx)), 'ok');
  assert.deepEqual(state(app)['log'], ['exit cart', 'do cart 3', 'enter paid']);
  assert.equal(code(await app.invoke('bogus', {}, ctx)), 'flow.noTransition');
  assert.equal(code(await app.invoke('ship', {}, ctx)), 'ship.failed');
  assert.equal((app.snapshot().flows['order'] as { state: string }).state, 'paid', 'a failed transition changes nothing');
});

const approvalDef = def({
  roles: { manager: { description: 'Approves.' }, finance: { description: 'Pays.' } },
  types: { Req: { type: 'object', properties: { id: { type: 'string' }, amount: { type: 'number' }, status: { type: 'string' }, note: { type: 'string' } }, required: ['id', 'amount'] } },
  state: { reqs: { type: 'Req[]', initial: [], scope: 'shared' }, log: { type: 'string[]', initial: [] } },
  flows: {
    approval: {
      description: 'Approval.',
      over: { collection: 'state.reqs', key: 'id', field: 'status' },
      initial: 'draft',
      states: {
        draft: { on: { submit: [{ to: 'review', if: 'item.amount > 500' }, { to: 'approved' }] } },
        review: {
          on: { approve: { to: 'approved', allow: "'manager' in user.roles", do: [{ patch: 'item', with: { note: '=`by ${user.id}`' } }] } },
          after: { P3D: { to: 'escalated' } },
        },
        escalated: { enter: [{ append: 'state.log', value: '=`escalated ${item.id} at ${index}`' }] },
        approved: { final: true },
      },
    },
  },
  actions: {
    add: { description: 'A.', input: { id: { type: 'string', description: 'i' }, amount: { type: 'number', description: 'a' } }, steps: [{ append: 'state.reqs', value: { id: '=input.id', amount: '=input.amount' } }] },
    act: { description: 'E.', input: { id: { type: 'string', description: 'i' }, e: { type: 'string', description: 'e' } }, steps: [{ send: 'submit', to: 'approval', key: '=input.id' }] },
    approve: { description: 'A.', input: { id: { type: 'string', description: 'i' } }, steps: [{ send: 'approve', to: 'approval', key: '=input.id' }] },
  },
});

test('collection flow: elements start in initial, if picks the transition, allow guards it, item is a write target', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, approvalDef);
  await app.invoke('add', { id: 'r1', amount: 100 }, ctx);
  await app.invoke('add', { id: 'r2', amount: 900 }, ctx);
  assert.deepEqual((state(app)['reqs'] as { status: string }[]).map((r) => r.status), ['draft', 'draft']);
  await app.invoke('act', { id: 'r1', e: 'submit' }, ctx);
  await app.invoke('act', { id: 'r2', e: 'submit' }, ctx);
  assert.deepEqual((state(app)['reqs'] as { status: string }[]).map((r) => r.status), ['approved', 'review']);
  // Carol presents a role the store never gave her; as a member she holds `finance` only, not `manager`.
  const nobody = { id: 'carol', kind: 'person' as const, roles: ['manager'], onBehalfOf: null };
  host.admit(app.ref, nobody, { roles: ['finance'] });
  const carolSession = await loadOk(host, approvalDef, nobody, app.ref.instance);
  assert.equal(code(await carolSession.invoke('approve', { id: 'r2' }, { surface: null })), 'flow.forbidden');
  assert.equal(code(await app.invoke('approve', { id: 'nope' }, ctx)), 'flow.noTransition');
  assert.equal(code(await app.invoke('approve', { id: 'r2' }, ctx)), 'ok');
  assert.deepEqual(state(app)['reqs'], [{ id: 'r1', amount: 100, status: 'approved' }, { id: 'r2', amount: 900, status: 'approved', note: 'by alice' }]);
});

test('after timers fire while active, survive a reload, and are cancelled when the instance moves on', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, approvalDef, alice, 'flows');
  await app.open('visual');
  await app.invoke('add', { id: 'a', amount: 900 }, ctx);
  await app.invoke('add', { id: 'b', amount: 900 }, ctx);
  await app.invoke('act', { id: 'a', e: 'submit' }, ctx);
  await advance(clock, app, 86_400_000);
  await app.invoke('act', { id: 'b', e: 'submit' }, ctx);
  await app.dispose();
  await advance(clock, app, 86_400_000);
  const again = await loadOk(host, approvalDef, alice, 'flows');
  await again.open('visual');
  await advance(clock, again, 86_400_000 + 1);
  assert.deepEqual((state(again)['reqs'] as { status: string }[]).map((r) => r.status), ['escalated', 'review']);
  assert.deepEqual(state(again)['log'], ['escalated a at 0']);
  await again.invoke('approve', { id: 'b' }, ctx);
  await advance(clock, again, 5 * 86_400_000);
  assert.deepEqual((state(again)['reqs'] as { status: string }[]).map((r) => r.status), ['escalated', 'approved']);
  const flowRecords = host.audit.query({ kind: 'flow' });
  assert.ok(flowRecords.some((r) => (r.data as Record<string, unknown>)['to'] === 'escalated' && (r.data as Record<string, unknown>)['event'] === null));
});

test('after timers wait while no surface is open, then fire once the app is active again', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, approvalDef);
  await app.invoke('add', { id: 'a', amount: 900 }, ctx);
  await app.invoke('act', { id: 'a', e: 'submit' }, ctx);
  await advance(clock, app, 4 * 86_400_000);
  assert.equal((state(app)['reqs'] as { status: string }[])[0]!.status, 'review');
  await app.open('visual');
  await advance(clock, app, 0);
  assert.equal((state(app)['reqs'] as { status: string }[])[0]!.status, 'escalated');
});

const misc = () =>
  def({
    state: { tasks: { type: 'any', initial: [] } },
    actions: {
      add: { description: 'A.', input: { id: { type: 'string', description: 'i' } }, steps: [{ append: 'state.tasks', value: '={ id: input.id }' }] },
      readd: { description: 'R.', input: { id: { type: 'string', description: 'i' } }, steps: [{ remove: 'state.tasks', where: 'item.id == input.id' }, { append: 'state.tasks', value: '={ id: input.id }' }] },
      poke: { description: 'P.', input: { id: { type: 'string', description: 'i' } }, steps: [{ send: 'poke', to: 'work', key: '=input.id' }] },
      shut: { description: 'S.', input: { id: { type: 'string', description: 'i' } }, steps: [{ send: 'shut', to: 'work', key: '=input.id' }] },
    },
    flows: {
      work: {
        description: 'W.',
        over: { collection: 'state.tasks', key: 'id', field: 'status' },
        initial: 'open',
        states: {
          open: { after: { PT1H: { to: 'expired' } }, on: { poke: { to: 'done', do: [{ fail: 'app.nope', message: 'no' }] }, shut: { to: 'done' } } },
          expired: { final: true },
          done: { final: true },
        },
      },
    },
  });

test('an element removed and added again in one action starts at initial, and its after timer counts from then', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, misc(), alice, 'readd');
  await app.open('visual').catch(() => undefined);
  assert.equal(code(await app.invoke('add', { id: 't1' }, ctx)), 'ok');
  await advance(clock, app, 50 * 60_000);
  assert.equal(code(await app.invoke('readd', { id: 't1' }, ctx)), 'ok');
  await advance(clock, app, 11 * 60_000);
  assert.deepEqual(state(app)['tasks'], [{ id: 't1', status: 'open' }], 'an hour has not passed since it was added again');
  await advance(clock, app, 50 * 60_000);
  assert.deepEqual(state(app)['tasks'], [{ id: 't1', status: 'expired' }]);
});

test('a transition is recorded once it has succeeded; one whose steps fail is recorded with its error', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, misc(), alice, 'rec');
  assert.equal(code(await app.invoke('add', { id: 't1' }, ctx)), 'ok');
  assert.equal(code(await app.invoke('poke', { id: 't1' }, ctx)), 'app.nope');
  assert.equal(code(await app.invoke('shut', { id: 't1' }, ctx)), 'ok');
  const flows = host.audit.query({ kind: 'flow' }).map((r) => ({ event: (r.data as { event: string }).event, outcome: r.outcome, code: r.error?.code ?? null }));
  assert.deepEqual(flows, [
    { event: 'poke', outcome: 'error', code: 'app.nope' },
    { event: 'shut', outcome: 'ok', code: null },
  ]);
  assert.deepEqual(state(app)['tasks'], [{ id: 't1', status: 'done' }]);
});

test('a final state accepts no event, and says so', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      actions: {
        close: { description: 'C.', steps: [{ send: 'close', to: 'door' }] },
        reopen: { description: 'R.', steps: [{ send: 'reopen', to: 'door' }] },
      },
      flows: {
        door: {
          description: 'D.',
          initial: 'open',
          states: { open: { on: { close: { to: 'shut' }, reopen: { to: 'open' } } }, shut: { final: true } },
        },
      },
    }),
  );
  assert.equal(code(await app.invoke('close', {}, ctx)), 'ok');
  const r = await app.invoke('reopen', {}, ctx);
  assert.equal(code(r), 'flow.noTransition');
  assert.match(!r.ok ? r.error.message : '', /door is in shut, which takes no events/);
  assert.deepEqual(app.snapshot().flows['door'], { state: 'shut' });
});
