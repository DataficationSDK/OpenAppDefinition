/**
 * The agent surface: which tools and resources it exposes, refusals that do
 * not tell an agent whether a name exists, and one definition of what a
 * principal holds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeProvider, agentFor, alice, assertNoSensitiveInAudit, bob, def, here, loadOk, makeHost, readJson, state } from './helpers.ts';
import type { AuditRecord } from '@openappdefinition/grants';
import type { App, Principal } from '../src/index.ts';
import type { TestHost } from './helpers.ts';

const surfaceDef = def({
  state: {
    plain: { type: 'number', initial: 1 },
    both: { type: 'number', initial: 2 },
    notCovered: { type: 'number', initial: 3 },
    secret: { type: 'string', initial: 'SECRET-NOT-INCLUDED', sensitive: true },
    shown: { type: 'string', initial: 'SECRET-SHOWN', sensitive: true },
    hidden: { type: 'string', initial: 'SECRET-HIDDEN', sensitive: true },
    n: { type: 'number', initial: 0 },
  },
  actions: {
    tool: { description: 'T.', input: { x: { type: 'number', description: 'x' } }, steps: [{ set: 'state.n', to: '=input.x' }] },
    both: { description: 'B.', steps: [{ set: 'state.n', to: -1 }] },
    notCovered: { description: 'N.', steps: [{ set: 'state.n', to: -2 }] },
    inner: { description: 'I.', internal: true, steps: [{ set: 'state.n', to: -3 }] },
  },
  surfaces: {
    agent: {
      tools: { include: ['tool', 'both', 'notCovered'] },
      resources: { include: ['plain', 'both', 'notCovered', 'shown', 'hidden'] },
    },
  },
});

/**
 * core.md section 12.1 lets `include` and `exclude` be given together, while
 * the 0.1 definition schema accepts only one of them, so a definition that
 * passes its checks cannot carry both. The exclusions are therefore added to
 * the loaded definition, which the runtime reads on every call.
 */
function excludeToo(app: App, tools: string[], resources: string[]): void {
  const agent = (app.definition.surfaces as { agent: { tools: Record<string, unknown>; resources: Record<string, unknown> } }).agent;
  agent.tools['exclude'] = tools;
  agent.resources['exclude'] = resources;
}

async function setup(d = surfaceDef): Promise<TestHost & { app: App; agent: Principal }> {
  const t = makeHost();
  const app = await loadOk(t.host, structuredClone(d));
  excludeToo(app, ['both'], ['both', 'hidden']);
  const agent = agentFor(alice);
  const access = t.host.grants.list({ kind: 'access', holder: 'alice' })[0]!;
  // Everything but `notCovered` is delegated, so the surface alone decides for the other names.
  t.host.grants.delegate(access.id, agent, { actions: ['tool', 'both', 'inner'], resources: ['plain', 'both', 'secret', 'shown', 'hidden', 'n'] }, alice);
  return { ...t, app, agent };
}

const errorOf = (r: { ok: boolean; error?: { code: string; message: string } }) => (r.ok ? undefined : r.error);

test('agent resources: include is applied first, then exclude removes from the result', async () => {
  const { app, agent } = await setup();
  assert.deepEqual(app.read('plain', { principal: agent }), { ok: true, value: 1 });
  assert.equal(app.read('both', { principal: agent }).ok, false, 'included and excluded is not exposed');
  assert.deepEqual(app.read('shown', { principal: agent }), { ok: true, value: 'SECRET-SHOWN' }, 'a sensitive entry that is included and not excluded');
  assert.equal(app.read('hidden', { principal: agent }).ok, false, 'a sensitive entry that is included and excluded');
  assert.equal(app.read('secret', { principal: agent }).ok, false, 'a sensitive entry that is not included');
});

test('agent resources without include: every entry that is not sensitive, less exclude', async () => {
  const d = def({
    state: { a: { type: 'number', initial: 1 }, b: { type: 'number', initial: 2 }, s: { type: 'string', initial: 'SECRET-S', sensitive: true } },
    surfaces: { agent: { resources: { exclude: ['b'] } } },
  });
  const { host } = makeHost();
  const app = await loadOk(host, d);
  const agent = agentFor(alice);
  host.grants.delegate(host.grants.list({ kind: 'access', holder: 'alice' })[0]!.id, agent, {}, alice);
  assert.equal(app.read('a', { principal: agent }).ok, true);
  assert.equal(app.read('b', { principal: agent }).ok, false);
  assert.equal(app.read('s', { principal: agent }).ok, false);
});

test('agent tools: include is applied first, then exclude removes from the result', async () => {
  const { app, agent } = await setup();
  const ctx = { principal: agent, surface: 'agent' } as const;
  assert.ok((await app.invoke('tool', { x: 5 }, ctx)).ok);
  assert.equal(errorOf(await app.invoke('both', {}, ctx))?.code, 'action.forbidden', 'included and excluded is not a tool');
  assert.equal(state(app)['n'], 5);
});

test('an agent cannot tell an unknown action from an internal, unexposed or uncovered one', async () => {
  const { app, agent, host } = await setup();
  const denials = () => host.audit.query({ kind: 'grant.deny' }).length;
  const before = denials();
  for (const surface of ['agent', null, 'visual'] as const) {
    const results = [];
    for (const name of ['nope', 'inner', 'both', 'notCovered']) results.push(await app.invoke(name, { x: 1 }, { principal: agent, surface }));
    const errors = results.map(errorOf);
    assert.ok(errors.every((e) => e !== undefined));
    for (const e of errors) assert.deepEqual(e, errors[0], `surface ${surface}`);
    assert.equal(errors[0]!.code, 'action.forbidden');
    assert.doesNotMatch(errors[0]!.message, /nope|inner|both|notCovered/);
    // The records an agent may read of its own invocations look alike too.
    const recs = results.map((r) => host.audit.get(r.record) as AuditRecord);
    const shape = (r: (typeof recs)[number]) => ({ kind: r.kind, outcome: r.outcome, error: r.error, keys: Object.keys(r.data as object).sort(), cause: r.cause ?? null });
    for (const r of recs) assert.deepEqual(shape(r), shape(recs[0]!));
  }
  assert.equal(denials(), before, 'no grant store denial tells the names apart');
  assert.equal(state(app)['n'], 0);
  assert.equal(errorOf(await app.invoke(42 as unknown as string, {}, { principal: agent, surface: 'agent' }))?.message, errorOf(await app.invoke('nope', {}, { principal: agent, surface: 'agent' }))?.message);
});

test('an agent cannot tell an unknown resource from an unexposed, sensitive or uncovered one', async () => {
  const { app, agent } = await setup();
  const errors = ['nope', 'both', 'secret', 'notCovered', 'hidden'].map((n) => errorOf(app.read(n, { principal: agent })));
  assert.ok(errors.every((e) => e !== undefined));
  for (const e of errors) assert.deepEqual(e, errors[0]);
  assert.equal(errors[0]!.code, 'action.forbidden');
  assert.doesNotMatch(errors[0]!.message, /nope|both|secret|notCovered|hidden/);
  // An agent with no access at all, or with access revoked, is refused the same way.
  const stranger = agentFor(bob, 'agent-2');
  assert.deepEqual(errorOf(app.read('plain', { principal: stranger })), errors[0]);
  assert.deepEqual(errorOf(await app.invoke('tool', { x: 1 }, { principal: stranger, surface: 'agent' })), errorOf(await app.invoke('nope', {}, { principal: agent, surface: 'agent' })));
});

test('an app without an agent surface refuses agents the same way', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, def({ state: { a: { type: 'number', initial: 1 } }, actions: { go: { description: 'G.', steps: [] } } }));
  const agent = agentFor(alice);
  host.grants.delegate(host.grants.list({ kind: 'access', holder: 'alice' })[0]!.id, agent, {}, alice);
  const { app: other, agent: otherAgent } = await setup();
  assert.deepEqual(errorOf(await app.invoke('go', {}, { principal: agent, surface: 'agent' })), errorOf(await other.invoke('nope', {}, { principal: otherAgent, surface: 'agent' })));
  assert.deepEqual(errorOf(app.read('a', { principal: agent })), errorOf(other.read('nope', { principal: otherAgent })));
});

test('persons keep the specific messages', async () => {
  const { app } = await setup();
  const ctx = { principal: alice, surface: null } as const;
  assert.match(errorOf(await app.invoke('nope', {}, ctx))!.message, /has no action nope/);
  assert.match(errorOf(await app.invoke('inner', {}, ctx))!.message, /internal/);
  assert.match(errorOf(await app.invoke('both', {}, { principal: alice, surface: 'agent' }))!.message, /not a tool of the agent surface/);
  assert.equal(errorOf(await app.invoke('tool', { x: 1 }, { principal: bob, surface: null }))?.code, 'grant.denied');
  assert.match(errorOf(app.read('nope', { principal: alice }))!.message, /there is no resource nope/);
  assert.equal(errorOf(app.read('plain', { principal: bob }))?.code, 'grant.denied');
});

test('an agent using a part directly is refused alike whatever the reason', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(host, readJson(join(here, 'fixtures/trip-planner.oad.json')));
  const part = app.parts['budget']!;
  const access = host.grants.list({ kind: 'access', holder: 'alice' })[0]!;
  const narrow = agentFor(alice, 'agent-narrow');
  host.grants.delegate(access.id, narrow, { actions: ['deposit'], resources: ['left'] }, alice);
  const full = agentFor(alice, 'agent-full');
  host.grants.delegate(access.id, full, {}, alice);
  const errors = [
    await part.invoke('nope', {}, { principal: full, surface: 'agent' }),
    await part.invoke('secretThing', {}, { principal: full, surface: 'agent' }),
    await part.invoke('logDeposit', { amount: 1 }, { principal: narrow, surface: 'agent' }),
  ].map(errorOf);
  for (const e of errors) assert.deepEqual(e, errors[0]);
  assert.equal(errors[0]!.code, 'action.forbidden');
  assert.ok((await part.invoke('logDeposit', { amount: 1 }, { principal: full, surface: 'agent' })).ok);
  const reads = [part.read('nope', { principal: full }), part.read('secret', { principal: full }), part.read('logged', { principal: narrow })].map(errorOf);
  for (const e of reads) assert.deepEqual(e, reads[0]);
  assert.deepEqual(part.read('logged', { principal: full }), { ok: true, value: 1 });
});

test('holding access follows the grant store, including the onBehalfOf chain', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(host, readJson(join(here, 'fixtures/trip-planner.oad.json')));
  const part = app.parts['budget']!;
  const access = host.grants.list({ kind: 'access', holder: 'alice' })[0]!;
  // The agent holds full access that alice delegated; it may use it only while acting for alice.
  host.grants.delegate(access.id, agentFor(alice), {}, alice);
  const forAlice = agentFor(alice);
  const forBob = agentFor(bob);
  assert.ok((await part.invoke('logDeposit', { amount: 2 }, { principal: forAlice, surface: 'agent' })).ok);
  assert.equal(errorOf(await part.invoke('logDeposit', { amount: 2 }, { principal: forBob, surface: 'agent' }))?.code, 'action.forbidden');
  assert.equal(part.read('logged', { principal: forBob }).ok, false);
  assert.deepEqual(part.read('logged', { principal: forAlice }), { ok: true, value: 2 });
  // A person acting for someone the grant chain does not pass through holds nothing for handlers either.
  const carol: Principal = { id: 'carol', kind: 'person', name: 'Carol', roles: [], onBehalfOf: null };
  host.grants.grantAccess(app.ref, carol, { actions: '*', resources: '*' }, alice);
  const press = '/surfaces/visual/views/home/body/children/1/on/press';
  const carolForBob: Principal = { ...carol, onBehalfOf: bob };
  assert.equal(errorOf(await app.dispatch(press, { principal: carolForBob, surface: 'visual' }))?.code, 'grant.denied');
  assert.equal(errorOf(await part.invoke('logDeposit', { amount: 2 }, { principal: carolForBob, surface: null }))?.code, 'grant.denied');
  assert.ok((await app.dispatch(press, { principal: carol, surface: 'visual' })).ok);
  assert.equal(state(app)['tripCost'], 500);
  assertNoSensitiveInAudit(host, app);
});
