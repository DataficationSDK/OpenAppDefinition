/**
 * Two people share one instance, and each has an agent. Neither agent
 * learns anything of the other person's values or grants through anything
 * the adapter sends. A narrow agent learns nothing of the other person's
 * invocations either; an agent with full access sees them in the audit log
 * in outline only, as every record of the instance (core section 15).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App, CallContext, CapabilityProvider, Host, ProviderInstance } from '@openappdefinition/runtime';
import { CORE, FakeProvider, agentFor, agentSession, alice, bob, connect, errorOf, loadOk, makeHost, outputOf, readText, ticks } from './helpers.ts';
import type { Session } from './helpers.ts';

/** Each person's marker: every value of theirs carries it, so a leak is a search for it. */
const ALICE = '1111';
const BOB = '6644';
const NAMES: Record<string, string> = { alice: `Alice Ownname ${ALICE}`, bob: `Bob Ownname ${BOB}` };

/** A list everyone logs to, with values of every scope and a value read from a directory for each person. */
const TOGETHER = {
  oad: '0.2',
  id: 'com.example.together',
  version: '1.0.0',
  meta: { name: 'Together', description: 'A list people share.' },
  uses: { catalogs: { core: CORE } },
  capabilities: {
    dir: { contract: 'core:directory', description: 'Who you are.', required: true },
    here: { contract: 'core:location', description: 'Where you are.', required: false },
  },
  grants: {
    lookUp: { capability: 'dir', scopes: ['directory.self'], reason: 'Show your name.', required: true },
    whereAmI: { capability: 'here', scopes: ['location.current'], reason: 'Show where you are.', required: false },
  },
  state: {
    total: { type: 'number', scope: 'shared', initial: 0, description: 'Items logged by everyone.' },
    note: { type: 'string', initial: '', description: 'Your last item.' },
    draft: { type: 'string', scope: 'session', initial: '', description: 'Your draft.' },
    place: { type: 'string', scope: 'device', initial: '', description: 'Your place.' },
    me: { type: 'core:Principal', sensitive: false, source: { call: 'dir.me' }, description: 'Who you are.' },
    who: { type: 'string', derive: 'user.person.id', description: 'Whose values these are.' },
  },
  actions: {
    log: {
      description: 'Logs an item.',
      input: { text: { type: 'string', description: 'The item.' } },
      output: 'string',
      steps: [{ set: 'state.total', to: '=state.total + 1' }, { set: 'state.note', to: '=input.text' }, { emit: 'logged', with: { text: '=input.text' } }, { return: '=state.note' }],
    },
    jot: {
      description: 'Keeps a draft and a place.',
      input: { text: { type: 'string', description: 'The text.' } },
      steps: [{ set: 'state.draft', to: '=input.text' }, { set: 'state.place', to: '=input.text' }],
    },
    check: { description: 'Fails, saying your last item.', steps: [{ fail: 'note.shown', message: '=`your last item is ${state.note}`' }] },
  },
  surfaces: { agent: { instructions: 'Log items.', events: { include: ['logged'] } } },
};

/** A directory that answers `me` with the name of the person the call is made for. */
class Directory implements CapabilityProvider {
  readonly id = 'test.directory';
  readonly contract = 'org.openappdefinition.core:directory';
  readonly version = '0.2.0';

  connect(): ProviderInstance {
    return {
      call: async (op: string, _input: unknown, ctx: CallContext) => {
        if (op !== 'me' || ctx.person === null) throw new Error('not here');
        return { id: ctx.person.id, kind: 'person', name: NAMES[ctx.person.id] ?? 'nobody', roles: [], onBehalfOf: null };
      },
      subscribe: () => () => {},
    };
  }
}

/** Everything one agent does: list, read and subscribe to all it may, call every tool, read the audit log and events. */
async function useEverything(s: Session, base: string, marker: string): Promise<void> {
  const { tools } = await s.client.listTools();
  const { resources } = await s.client.listResources();
  for (const r of resources) {
    await s.client.readResource({ uri: r.uri });
    await s.client.subscribeResource({ uri: r.uri }).catch(() => {});
  }
  for (const t of tools) await s.call(t.name, { text: `agent item ${marker}` });
  await s.call('check');
  await readText(s.client, `${base}/audit`);
  await readText(s.client, `${base}/events`);
  await readText(s.client, `${base}/manifest`);
}

function assertNever(s: Session, marker: string, label: string): void {
  for (const m of s.sent) assert.ok(!m.includes(marker), `${label} learned ${marker} in ${m.slice(0, 300)}`);
}

async function people(bobAccess: { actions?: '*' } = {}): Promise<{ host: Host; clock: { advance(ms: number): void }; aliceApp: App; bobApp: App }> {
  const { host, clock } = makeHost({ providers: [new Directory(), new FakeProvider('test.location', 'org.openappdefinition.core:location', { current: () => ({ lat: 1, lon: 1 }) }, '0.2.0')] });
  const aliceApp = await loadOk(host, TOGETHER, alice);
  host.admit(aliceApp.ref, bob, bobAccess);
  const bobApp = await loadOk(host, TOGETHER, bob, aliceApp.ref.instance);
  return { host, clock, aliceApp, bobApp };
}

test("agents of two people on one instance learn nothing of the other person's values or grants, and of invocations only outlines with full access", async () => {
  // Bob may use every action, and so may an agent of his given all his access.
  const { host, clock, aliceApp, bobApp } = await people({ actions: '*' });
  const base = `oad://com.example.together/${encodeURIComponent(aliceApp.ref.instance)}`;
  // Each person answers their own optional request for location, at a different time.
  await aliceApp.ask();
  clock.advance(60_000);
  await bobApp.ask();
  // Each person's own work, with values that carry their marker.
  assert.ok((await aliceApp.invoke('log', { text: `alice item ${ALICE}` }, { surface: null })).ok);
  assert.ok((await aliceApp.invoke('jot', { text: `alice draft ${ALICE}` }, { surface: null })).ok);
  assert.ok((await bobApp.invoke('log', { text: `bob item ${BOB}` }, { surface: null })).ok);
  assert.ok((await bobApp.invoke('jot', { text: `bob draft ${BOB}` }, { surface: null })).ok);
  await bobApp.settled();

  // Alice's agent holds a list of actions, so not full access; bob's holds all bob has, which is full access.
  const a = await connect({ host, app: await agentSession(host, aliceApp, agentFor(alice, 'agent-a'), { actions: ['log', 'jot', 'check'] }) });
  const b = await connect({ host, app: await agentSession(host, bobApp, agentFor(bob, 'agent-b')) });

  // A derived entry that reads user is read for the agent, as its person's value.
  assert.equal(JSON.parse(await readText(a.client, `${base}/state/who`)), 'alice');
  assert.equal(JSON.parse(await readText(b.client, `${base}/state/who`)), 'bob');
  // Values of user scope and sourced values are each person's own; the shared total is everyone's.
  assert.equal(JSON.parse(await readText(a.client, `${base}/state/note`)), `alice item ${ALICE}`);
  assert.equal(JSON.parse(await readText(b.client, `${base}/state/note`)), `bob item ${BOB}`);
  await aliceApp.settled();
  assert.equal(JSON.parse(await readText(b.client, `${base}/state/total`)), 2);
  assert.equal(JSON.parse(await readText(a.client, `${base}/state/me`))?.name, NAMES['alice']);
  assert.equal(JSON.parse(await readText(b.client, `${base}/state/me`))?.name, NAMES['bob']);

  await useEverything(a, base, ALICE);
  await useEverything(b, base, BOB);
  // Each person and each agent acts again while the other agent listens.
  await bobApp.invoke('log', { text: `bob again ${BOB}` }, { surface: null });
  await aliceApp.invoke('log', { text: `alice again ${ALICE}` }, { surface: null });
  await b.call('log', { text: `bob agent again ${BOB}` });
  await a.call('log', { text: `alice agent again ${ALICE}` });
  await aliceApp.settled();
  await ticks();
  await useEverything(a, base, ALICE);
  await useEverything(b, base, BOB);

  // Its own failure tells the agent its own person's value, and never the other's.
  assert.match(errorOf(await a.call('check')).message, new RegExp(ALICE));
  // The manifest shows the instance's grants and its own person's personal grant, never the other person's.
  const grantsOf = async (s: Session): Promise<{ request: string; issuedAt: string }[]> => JSON.parse(await readText(s.client, `${base}/manifest`)).grants;
  assert.deepEqual((await grantsOf(a)).filter((g) => g.request === 'whereAmI').map((g) => g.issuedAt), ['2026-03-02T09:00:00Z']);
  assert.deepEqual((await grantsOf(b)).filter((g) => g.request === 'whereAmI').map((g) => g.issuedAt), ['2026-03-02T09:01:00Z']);
  // The audit log shows each agent its own invocations and what they caused, nothing of the other person's.
  // An outline does not say who acted, so the log itself is asked whose each record is.
  const actorOf = (id: string): { id: string; onBehalfOf?: { id: string } } | undefined => (host.audit.get(id) as { principal?: { id: string; onBehalfOf?: { id: string } } } | undefined)?.principal;
  const audit = JSON.parse(await readText(a.client, `${base}/audit`)) as { records: { id: string }[] };
  assert.ok(audit.records.length > 0);
  assert.ok(audit.records.every((r) => actorOf(r.id) !== undefined));
  assert.ok(audit.records.every((r) => actorOf(r.id)?.id !== 'bob' && actorOf(r.id)?.id !== 'agent-b' && actorOf(r.id)?.onBehalfOf?.id !== 'bob'));
  // Events carry a name and a time only, and only those of work done for the agent's own person.
  const events = JSON.parse(await readText(a.client, `${base}/events`)) as { events: Record<string, unknown>[] };
  assert.ok(events.events.length > 0);
  for (const e of events.events) assert.deepEqual(Object.keys(e).sort(), ['at', 'name', 'seq']);

  // In the other direction too: bob's narrow agent, and alice's agent with all her access, which is full access.
  const c = await connect({ host, app: await agentSession(host, aliceApp, agentFor(alice, 'agent-c')) });
  const d = await connect({ host, app: await agentSession(host, bobApp, agentFor(bob, 'agent-d'), { actions: ['log', 'jot', 'check'] }) });
  await d.call('log', { text: `bob narrow agent ${BOB}` });
  await d.call('check');
  await bobApp.settled();
  type Rec = { id: string; outline?: boolean; kind: string; principal?: unknown; data?: Record<string, unknown>; error?: Record<string, unknown> };
  const auditOf = async (s: Session): Promise<Rec[]> => (JSON.parse(await readText(s.client, `${base}/audit`)) as { records: Rec[] }).records;
  // Whose work a record is, as the log holds it: an outline does not say who acted.
  const whose = (r: Rec): string | undefined => {
    const p = actorOf(r.id) as { id: string; onBehalfOf?: { id: string } | null } | undefined;
    return p?.onBehalfOf?.id ?? p?.id;
  };
  // A narrow agent sees nothing of the other person.
  for (const [s, other] of [[a, 'bob'], [d, 'alice']] as const) {
    const records = await auditOf(s);
    assert.ok(records.length > 0);
    assert.deepEqual(records.filter((r) => whose(r) === other), [], `a narrow agent sees nothing of ${other}`);
  }
  // An agent with full access sees every record of the instance in outline, the other person's invocations among them:
  // what was done and when, without who acted, with no input, no output and no message.
  for (const [s, other, marker] of [[b, 'alice', ALICE], [c, 'bob', BOB]] as const) {
    const records = (await auditOf(s)).filter((r) => whose(r) === other);
    assert.ok(records.some((r) => r.kind === 'action' && r.data?.['action'] === 'log'), `the invocations of ${other} are seen`);
    assert.ok(records.some((r) => r.kind === 'action' && r.error !== undefined), `a failed invocation of ${other} is seen`);
    for (const r of records) {
      assert.equal(r.outline, true, 'in outline');
      assert.equal(r.principal, undefined, 'an outline does not say who acted');
      for (const key of ['input', 'output', 'message', 'value', 'values']) assert.equal(r.data?.[key], undefined, `no ${key}`);
      assert.equal(r.error?.['message'], undefined, 'no message');
      assert.ok(!JSON.stringify(r).includes(marker));
    }
  }

  assertNever(a, BOB, "alice's agent");
  assertNever(a, 'Bob Ownname', "alice's agent");
  assertNever(b, ALICE, "bob's agent");
  assertNever(b, 'Alice Ownname', "bob's agent");
  assertNever(c, BOB, "alice's agent with full access");
  assertNever(d, ALICE, "bob's narrow agent");
  for (const s of [a, b, c, d]) await s.close();
});

test('a change notice reaches an agent only for a resource it may read, and only when its own view changed', async () => {
  const { host, aliceApp, bobApp } = await people();
  const base = `oad://com.example.together/${encodeURIComponent(aliceApp.ref.instance)}`;
  const a = await connect({ host, app: await agentSession(host, aliceApp, agentFor(alice, 'agent-a'), { actions: ['log'], resources: ['note', 'total'] }) });
  await a.client.subscribeResource({ uri: `${base}/state/note` });
  await a.client.subscribeResource({ uri: `${base}/state/total` });
  await a.client.subscribeResource({ uri: `${base}/events` });
  // Bob's note changes and the shared total too: alice's agent hears of the total only, and of no event of bob's.
  await bobApp.invoke('log', { text: `bob item ${BOB}` }, { surface: null });
  await bobApp.settled();
  await ticks();
  assert.deepEqual(a.updates, [`${base}/state/total`]);
  a.updates.length = 0;
  // Alice's own work changes her note and raises her event.
  assert.equal(outputOf(await a.call('log', { text: 'mine' })), 'mine');
  await ticks();
  assert.deepEqual([...a.updates].sort(), [`${base}/events`, `${base}/state/note`, `${base}/state/total`]);
  for (const n of a.sent.filter((m) => m.includes('notifications/resources/updated'))) assert.deepEqual(Object.keys(JSON.parse(n).params), ['uri']);
  // Entries it may not read send nothing, though they changed.
  a.updates.length = 0;
  await aliceApp.invoke('jot', { text: 'a draft' }, { surface: null });
  await aliceApp.settled();
  await ticks();
  assert.deepEqual(a.updates, []);
  assertNever(a, BOB, "alice's agent");
  await a.close();
});

test("dismissing the agent's person ends the agent's session", async () => {
  const { host, aliceApp, bobApp } = await people();
  const ends: string[] = [];
  const b = await connect({ host, app: await agentSession(host, bobApp, agentFor(bob, 'agent-b')), onEnd: (r) => ends.push(r) });
  assert.ok((await b.client.listTools()).tools.length > 0);
  host.dismiss(aliceApp.ref, bob);
  await ticks();
  assert.deepEqual((await b.client.listTools()).tools, []);
  assert.deepEqual(errorOf(await b.call('log', { text: 'x' })), { code: 'action.forbidden', message: 'this action is not available' });
  assert.deepEqual(ends, ['ended']);
  await b.close();
});
