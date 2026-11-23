/**
 * What the audit log says about causes, declined permissions and refusals:
 * a state change names the action whose step made it, a timed transition
 * names the transition that started its wait, a declined or unanswered
 * request and the load it failed are recorded, and messages carry neither
 * guard text nor grant ids.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, alice, approver, def, loadOk, makeHost, state } from './helpers.ts';
import type { AuditRecord } from '@openappdefinition/grants';
import type { App } from '../src/index.ts';

const ctx = { surface: null } as const;
const BANK = 'org.openappdefinition.test:bank';

function invokeOf(records: AuditRecord[], action: string): AuditRecord {
  return records.find((r) => r.kind === 'action' && (r.data as Record<string, unknown>)['action'] === action && (r.data as Record<string, unknown>)['phase'] === 'invoke')!;
}

function stateRecords(records: AuditRecord[]): { cause: string | undefined; changes: Record<string, string[]> }[] {
  return records.filter((r) => r.kind === 'state' && (r.data as Record<string, unknown>)['changes'] !== undefined).map((r) => ({ cause: r.cause, changes: (r.data as { changes: Record<string, string[]> }).changes }));
}

test('a state change names the action whose step wrote it, also a nested action and a part action', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(
    host,
    def({
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, t: { id: 'org.openappdefinition.test', version: '^1.0.0' } }, definitions: { budgetApp: { id: 'com.example.budget', version: '^1.2.0' } } },
      capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
      grants: { readBank: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
      parts: { budget: { definition: 'budgetApp', with: { goal: '=state.goal' }, capabilities: { bank: 'bank' } } },
      state: { goal: { type: 'number', initial: 100 }, x: { type: 'number', initial: 0 }, y: { type: 'number', initial: 0 } },
      actions: {
        outer: { description: 'O.', steps: [{ set: 'state.y', to: 1 }, { run: 'inner' }] },
        inner: { description: 'I.', internal: true, steps: [{ set: 'state.x', to: 2 }] },
        onlyNested: { description: 'N.', steps: [{ run: 'inner2' }] },
        inner2: { description: 'I.', internal: true, steps: [{ set: 'state.x', to: 3 }] },
        log: { description: 'L.', steps: [{ run: 'budget.logDeposit', with: { amount: 5 } }] },
      },
    }),
  );
  let mark = host.audit.query({}).length;
  assert.ok((await app.invoke('outer', {}, ctx)).ok);
  let records = host.audit.query({}).slice(mark);
  let changes = stateRecords(records);
  assert.deepEqual(changes, [
    { cause: invokeOf(records, 'outer').id, changes: { '': ['state.y'] } },
    { cause: invokeOf(records, 'inner').id, changes: { '': ['state.x'] } },
  ]);

  mark = host.audit.query({}).length;
  assert.ok((await app.invoke('onlyNested', {}, ctx)).ok);
  records = host.audit.query({}).slice(mark);
  assert.deepEqual(stateRecords(records), [{ cause: invokeOf(records, 'inner2').id, changes: { '': ['state.x'] } }], 'one record, caused by the nested action');

  mark = host.audit.query({}).length;
  assert.ok((await app.invoke('log', {}, ctx)).ok);
  records = host.audit.query({}).slice(mark);
  const part = invokeOf(records, 'logDeposit');
  assert.deepEqual((part.data as Record<string, unknown>)['part'], ['budget']);
  const logged = stateRecords(records).find((r) => (r.changes['budget'] ?? []).includes('state.logged'))!;
  assert.equal(logged.cause, part.id);
  assert.equal(state(app.parts['budget']!)['logged'], 5);
});

const waiting = def({
  state: { n: { type: 'integer', initial: 0 } },
  actions: { start: { description: 'S.', steps: [{ send: 'go', to: 'wait' }] } },
  flows: { wait: { description: 'W.', initial: 'idle', states: { idle: { on: { go: { to: 'waiting' } } }, waiting: { after: { PT1H: { to: 'done', do: [{ set: 'state.n', to: 1 }] } } }, done: { final: true } } } },
});

function flowTo(records: AuditRecord[], to: string): AuditRecord | undefined {
  return records.find((r) => r.kind === 'flow' && (r.data as Record<string, unknown>)['to'] === to);
}

test('a timed transition names the transition that put the instance in its state, across a restart too', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, waiting, alice, 'inst');
  await app.open('visual');
  assert.ok((await app.invoke('start', {}, ctx)).ok);
  await app.dispose();
  const again = await loadOk(host, waiting, alice, 'inst');
  await again.open('visual');
  await advance(clock, again, 3600_000);
  assert.equal(state(again)['n'], 1);
  const records = host.audit.query({});
  const entered = flowTo(records, 'waiting')!;
  const left = flowTo(records, 'done')!;
  assert.equal(left.cause, entered.id);
  assert.equal(host.audit.why(left.id)[0]!.id, invokeOf(records, 'start').id, 'the chain leads back to the action that started the wait');
});

function grantDef(required: boolean) {
  return def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
    grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.', required } },
  });
}

test('a request the approver declines is recorded, with the request, the decision and who declined', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, {});
  const { host } = makeHost({ providers: [bank], approver: approver({ read: false }) });
  const app: App = await loadOk(host, grantDef(false));
  // An optional request is asked when the host puts it to the person.
  assert.equal(host.audit.query({ app: app.ref, kind: 'grant.deny' }).length, 0);
  assert.deepEqual((await app.ask()).declined, ['read']);
  const denied = host.audit.query({ app: app.ref, kind: 'grant.deny' });
  assert.equal(denied.length, 1);
  assert.deepEqual(denied[0]!.data, { check: 'issue', request: 'read', part: [], personal: false, capability: 'bank', decision: 'declined' });
  assert.equal(denied[0]!.principal?.id, 'alice');
});

test('a request nobody answers is recorded as declined, and a load it fails is recorded as failed', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, {});
  const { host } = makeHost({ providers: [bank], approver: { decide: async () => ({}) } });
  const r = await host.load(grantDef(true), { principal: alice, instance: 'x' });
  assert.equal(r.ok, false);
  const records = host.audit.query({ app: { id: 'com.example.test', instance: 'x' } });
  const denied = records.find((x) => x.kind === 'grant.deny')!;
  assert.deepEqual(denied.data, { check: 'issue', request: 'read', part: [], personal: false, capability: 'bank', decision: 'declined', answered: false });
  const load = records.find((x) => x.kind === 'lifecycle' && (x.data as Record<string, unknown>)['event'] === 'load' && x.outcome === 'ok')!;
  const failed = records.find((x) => x.kind === 'lifecycle' && x.outcome === 'error')!;
  assert.deepEqual(failed.data, { event: 'load', phase: 'result' });
  assert.equal(failed.error?.code, 'resolution.failed');
  assert.match(failed.error!.message, /the required grant read received no answer/);
  // The failed load names the decline that failed it, which the load caused.
  assert.equal(failed.cause, denied.id);
  assert.equal(denied.cause, load.id);
});

test('refusals carry neither the guard text nor a grant id; the records keep the id', async () => {
  const bank = new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank], approver: approver({ read: { rate: { count: 1, per: 'P1D' } } }) });
  const app = await loadOk(
    host,
    def({
      capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
      grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
      state: { secretLimit: { type: 'number', initial: 42 } },
      actions: {
        guarded: { description: 'G.', input: { v: { type: 'number', description: 'v' } }, allow: 'input.v < state.secretLimit', steps: [] },
        read: { description: 'R.', steps: [{ call: 'bank.listTransactions', with: {} }] },
      },
    }),
  );
  const refused = await app.invoke('guarded', { v: 100 }, ctx);
  assert.equal(!refused.ok && refused.error.code, 'action.forbidden');
  assert.equal(!refused.ok && refused.error.message, 'guarded is not allowed');
  assert.ok(!JSON.stringify(host.audit.query({ app: app.ref })).includes('secretLimit'), 'the guard text is in no record either');

  assert.ok((await app.invoke('read', {}, ctx)).ok);
  const limited = await app.invoke('read', {}, ctx);
  assert.equal(!limited.ok && limited.error.code, 'grant.rateLimited');
  const grant = host.grants.list({ kind: 'capability', app: app.ref })[0]!;
  assert.ok(!limited.ok && !limited.error.message.includes(grant.id), !limited.ok ? limited.error.message : '');
  const op = host.audit.query({ app: app.ref, kind: 'operation' }).at(-1)!;
  assert.equal((op.data as Record<string, unknown>)['grant'], grant.id);
  assert.ok(!String(op.error?.message).includes(grant.id));
  const deny = host.audit.query({ app: app.ref, kind: 'grant.deny' }).at(-1)!;
  assert.equal((deny.data as Record<string, unknown>)['grant'], grant.id);
});
