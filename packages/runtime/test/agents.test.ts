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
 * the 0.2 definition schema accepts only one of them, so a definition that
 * passes its checks cannot carry both. The exclusions are therefore added to
 * the loaded definition, which the runtime reads on every call.
 */
function excludeToo(app: App, tools: string[], resources: string[]): void {
  const agent = (app.definition.surfaces as { agent: { tools: Record<string, unknown>; resources: Record<string, unknown> } }).agent;
  agent.tools['exclude'] = tools;
  agent.resources['exclude'] = resources;
}

/** Alice's session, and a session of an agent acting for her, to which she delegated everything but `notCovered`. */
async function setup(d = surfaceDef): Promise<TestHost & { app: App; agent: Principal; ag: App }> {
  const t = makeHost();
  const app = await loadOk(t.host, structuredClone(d), alice, 'surface');
  const agent = agentFor(alice);
  // Everything but `notCovered` is delegated, so the surface alone decides for the other names.
  assert.ok(app.delegate(agent, { actions: ['tool', 'both', 'inner'], resources: ['plain', 'both', 'secret', 'shown', 'hidden', 'n'] }).ok);
  const ag = await loadOk(t.host, structuredClone(d), agent, 'surface');
  // The instance runs one definition; its sessions read it, so the exclusions reach the agent's too.
  excludeToo(app, ['both'], ['both', 'hidden']);
  return { ...t, app, agent, ag };
}

const errorOf = (r: { ok: boolean; error?: { code: string; message: string } }) => (r.ok ? undefined : r.error);

test('agent resources: include is applied first, then exclude removes from the result', async () => {
  const { ag } = await setup();
  assert.deepEqual(ag.read('plain'), { ok: true, value: 1 });
  assert.equal(ag.read('both').ok, false, 'included and excluded is not exposed');
  assert.deepEqual(ag.read('shown'), { ok: true, value: 'SECRET-SHOWN' }, 'a sensitive entry that is included and not excluded');
  assert.equal(ag.read('hidden').ok, false, 'a sensitive entry that is included and excluded');
  assert.equal(ag.read('secret').ok, false, 'a sensitive entry that is not included');
});

test('agent resources without include: every entry that is not sensitive, less exclude', async () => {
  const d = def({
    state: { a: { type: 'number', initial: 1 }, b: { type: 'number', initial: 2 }, s: { type: 'string', initial: 'SECRET-S', sensitive: true } },
    surfaces: { agent: { resources: { exclude: ['b'] } } },
  });
  const { host } = makeHost();
  const app = await loadOk(host, d, alice, 'x');
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, {}).ok);
  const ag = await loadOk(host, d, agent, 'x');
  assert.equal(ag.read('a').ok, true);
  assert.equal(ag.read('b').ok, false);
  assert.equal(ag.read('s').ok, false);
});

test('agent tools: include is applied first, then exclude removes from the result', async () => {
  const { app, ag } = await setup();
  const ctx = { surface: 'agent' } as const;
  assert.ok((await ag.invoke('tool', { x: 5 }, ctx)).ok);
  assert.equal(errorOf(await ag.invoke('both', {}, ctx))?.code, 'action.forbidden', 'included and excluded is not a tool');
  assert.equal(state(app)['n'], 5);
});

test('an agent cannot tell an unknown action from an internal, unexposed or uncovered one', async () => {
  const { app, ag, host } = await setup();
  const denials = () => host.audit.query({ kind: 'grant.deny' }).length;
  const before = denials();
  for (const surface of ['agent', null, 'visual'] as const) {
    const results = [];
    for (const name of ['nope', 'inner', 'both', 'notCovered']) results.push(await ag.invoke(name, { x: 1 }, { surface }));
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
  assert.equal(errorOf(await ag.invoke(42 as unknown as string, {}, { surface: 'agent' }))?.message, errorOf(await ag.invoke('nope', {}, { surface: 'agent' }))?.message);
});

test('an agent cannot tell an unknown resource from an unexposed, sensitive or uncovered one', async () => {
  const { app, agent, ag, host } = await setup();
  const errors = ['nope', 'both', 'secret', 'notCovered', 'hidden'].map((n) => errorOf(ag.read(n)));
  assert.ok(errors.every((e) => e !== undefined));
  for (const e of errors) assert.deepEqual(e, errors[0]);
  assert.equal(errors[0]!.code, 'action.forbidden');
  assert.doesNotMatch(errors[0]!.message, /nope|both|secret|notCovered|hidden/);
  const unknownAction = errorOf(await ag.invoke('nope', {}, { surface: 'agent' }));
  // An agent with no access at all cannot open a session; one whose access was revoked is refused the same way.
  const stranger = await host.load(surfaceDef, { principal: agentFor(bob, 'agent-2'), instance: 'surface' });
  assert.equal(!stranger.ok && stranger.error.code, 'instance.forbidden');
  // Access taken away ends the agent's session: whatever it asks, it is told the session ended, never what exists.
  assert.ok(app.undelegate(agent).ok);
  const ended = errorOf(ag.read('plain'));
  assert.equal(ended?.code, 'grant.denied');
  assert.deepEqual(errorOf(ag.read('nope')), ended);
  assert.deepEqual(errorOf(await ag.invoke('tool', { x: 1 }, { surface: 'agent' })), ended);
  void unknownAction;
});

test('an app without an agent surface refuses agents the same way', async () => {
  const { host } = makeHost();
  const plain = def({ state: { a: { type: 'number', initial: 1 } }, actions: { go: { description: 'G.', steps: [] } } });
  const app = await loadOk(host, plain, alice, 'plain');
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, {}).ok);
  const ag = await loadOk(host, plain, agent, 'plain');
  const { ag: other } = await setup();
  assert.deepEqual(errorOf(await ag.invoke('go', {}, { surface: 'agent' })), errorOf(await other.invoke('nope', {}, { surface: 'agent' })));
  assert.deepEqual(errorOf(ag.read('a')), errorOf(other.read('nope')));
});

test('persons keep the specific messages', async () => {
  const { app, host } = await setup();
  const ctx = { surface: null } as const;
  assert.match(errorOf(await app.invoke('nope', {}, ctx))!.message, /has no action nope/);
  assert.match(errorOf(await app.invoke('inner', {}, ctx))!.message, /internal/);
  assert.match(errorOf(await app.invoke('both', {}, { surface: 'agent' }))!.message, /not a tool of the agent surface/);
  assert.match(errorOf(app.read('nope'))!.message, /there is no resource nope/);
  // A member whose access covers only some actions and resources is told what they may not do.
  // A limit on resources binds agents only: a person who holds access sees what the surfaces show.
  assert.throws(() => host.admit(app.ref, bob, { actions: ['both'], resources: ['n'] }), /binds agents only/);
  host.admit(app.ref, bob, { actions: ['both'] });
  const b = await loadOk(host, surfaceDef, bob, 'surface');
  assert.equal(errorOf(await b.invoke('tool', { x: 1 }, ctx))?.code, 'grant.denied');
  assert.deepEqual(b.read('plain'), { ok: true, value: 1 });
});

test('an agent using a part directly is refused alike whatever the reason', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const trip = readJson(join(here, 'fixtures/trip-planner.oad.json'));
  const app = await loadOk(host, trip, alice, 'trip');
  const narrow = agentFor(alice, 'agent-narrow');
  assert.ok(app.delegate(narrow, { actions: ['deposit'], resources: ['left'] }).ok);
  const full = agentFor(alice, 'agent-full');
  assert.ok(app.delegate(full, {}).ok);
  const fullPart = (await loadOk(host, trip, full, 'trip')).parts['budget']!;
  const narrowPart = (await loadOk(host, trip, narrow, 'trip')).parts['budget']!;
  const errors = [
    await fullPart.invoke('nope', {}, { surface: 'agent' }),
    await fullPart.invoke('secretThing', {}, { surface: 'agent' }),
    await narrowPart.invoke('logDeposit', { amount: 1 }, { surface: 'agent' }),
  ].map(errorOf);
  for (const e of errors) assert.deepEqual(e, errors[0]);
  assert.equal(errors[0]!.code, 'action.forbidden');
  assert.ok((await fullPart.invoke('logDeposit', { amount: 1 }, { surface: 'agent' })).ok);
  const reads = [fullPart.read('nope'), fullPart.read('secret'), narrowPart.read('logged')].map(errorOf);
  for (const e of reads) assert.deepEqual(e, reads[0]);
  assert.deepEqual(fullPart.read('logged'), { ok: true, value: 1 });
});

test('holding access follows the grant store, including the onBehalfOf chain', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const trip = readJson(join(here, 'fixtures/trip-planner.oad.json'));
  const app = await loadOk(host, trip, alice, 'trip');
  // The agent holds full access that Alice delegated; it may use it only while acting for Alice.
  assert.ok(app.delegate(agentFor(alice), {}).ok);
  const forAlice = await loadOk(host, trip, agentFor(alice), 'trip');
  assert.ok((await forAlice.parts['budget']!.invoke('logDeposit', { amount: 2 }, { surface: 'agent' })).ok);
  const forBob = await host.load(trip, { principal: agentFor(bob), instance: 'trip' });
  assert.equal(!forBob.ok && forBob.error.code, 'instance.forbidden');
  assert.deepEqual(forAlice.parts['budget']!.read('logged'), { ok: true, value: 2 });
  // A person never acts on behalf of anyone: such a principal cannot load.
  const carol: Principal = { id: 'carol', kind: 'person', name: 'Carol', roles: [], onBehalfOf: null };
  host.admit(app.ref, carol, { actions: '*', resources: '*' });
  const carolForBob = await host.load(trip, { principal: { ...carol, onBehalfOf: bob }, instance: 'trip' });
  assert.equal(carolForBob.ok, false);
  const c = await loadOk(host, trip, carol, 'trip');
  const press = '/surfaces/visual/views/home/body/children/1/on/press';
  assert.ok((await c.dispatch(press, { surface: 'visual' })).ok);
  // `tripCost` is a `user` value: Carol's write is hers, and Alice's stays as it was.
  assert.equal(state(c)['tripCost'], 500);
  assert.equal(state(app)['tripCost'], 300);
  assertNoSensitiveInAudit(host, app);
});
