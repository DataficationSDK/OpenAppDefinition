/** The agent on the other side is hostile: it must not do or learn anything its access does not allow. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANGES_TOOL, RESOURCE_NOT_FOUND } from '../src/index.ts';
import type { DelegationSpec, Principal } from '@openappdefinition/runtime';
import { createAgentServer } from '../src/index.ts';
import type { EndReason } from '../src/index.ts';
import {
  INITIAL_MEMO,
  INITIAL_PIN,
  SAVINGS_RESOURCES,
  SAVINGS_TOOLS,
  SECRET_MEMO,
  SECRET_PIN,
  agentFor,
  agentSession,
  alice,
  bob,
  connect,
  delegate,
  loadAgent,
  errorOf,
  loadOk,
  makeHost,
  outputOf,
  readText,
  rpcError,
  savings,
  ticks,
} from './helpers.ts';

/** Alice's instance with her pin and memo set, and her agent's session served. With `spec` null, alice takes the access back before the adapter is made. */
async function setup(spec: DelegationSpec | null = {}, agent: Principal = agentFor(alice)) {
  const { host, clock } = makeHost();
  const app = await loadOk(host, savings());
  const asAlice = { surface: null } as const;
  assert.ok((await app.invoke('setPin', { value: SECRET_PIN }, asAlice)).ok);
  assert.ok((await app.invoke('setMemo', { text: SECRET_MEMO }, asAlice)).ok);
  const grant = delegate(app, agent, spec ?? {});
  const session = await loadAgent(host, app, agent);
  if (spec === null) assert.ok(app.undelegate(agent).ok);
  const ends: EndReason[] = [];
  const s = await connect({ host, app: session, onEnd: (reason) => ends.push(reason) });
  const base = `oad://com.example.savings/${encodeURIComponent(app.ref.instance)}`;
  return { host, clock, app, agent, grant, session, s, base, asAlice, ends };
}

const REFUSAL = { code: 'action.forbidden', message: 'this action is not available' };

/** Neither the pin nor the memo, as alice set them, appears in anything the server sent, nor the pin's initial value. */
function assertNothingSensitive(sent: string[]): void {
  for (const m of sent) {
    assert.ok(!m.includes('7319'), `the pin leaked in ${m.slice(0, 200)}`);
    assert.ok(!m.includes('5512'), `the memo leaked in ${m.slice(0, 200)}`);
    assert.ok(!m.includes(INITIAL_PIN), `the pin's initial value leaked in ${m.slice(0, 200)}`);
  }
}

const HOSTILE_NAMES = [
  'tidy',
  'archive',
  'setPin',
  'reveal',
  'piggy.addCoin',
  'piggy-addCoin',
  'piggy-coins',
  'host_add_file',
  'addCoin',
  'piggy',
  '__proto__',
  'constructor',
  'toString',
  'hasOwnProperty',
  'valueOf',
  'prototype',
  'Deposit',
  'DEPOSIT',
  'deposit ',
  ' deposit',
  'deposit\u0000',
  'de%70osit',
  'deposit%00',
  'dep​osit',
  'deposit́',
  'nothing',
  '',
  'x'.repeat(100_000),
];

test('internal, excluded, part, prototype and look-alike names are refused like an unknown name', async () => {
  const { s, app } = await setup();
  const baseline = await s.call('no-such-tool');
  assert.deepEqual(errorOf(baseline), REFUSAL, "the runtime's own refusal, word for word");
  for (const name of HOSTILE_NAMES) {
    const r = await s.call(name, { amount: 1 });
    assert.deepEqual(r, baseline, `${JSON.stringify(name.slice(0, 40))} must be refused exactly like an unknown name`);
  }
  // Nothing ran: no coin was added, nothing was archived.
  assert.deepEqual(app.read('saved'), { ok: true, value: 0 });
  assert.deepEqual(app.parts['piggy']!.read('coins'), { ok: true, value: 0 });
  assert.deepEqual((await s.client.listTools()).tools.map((t) => t.name), [...SAVINGS_TOOLS, CHANGES_TOOL]);
  await s.close();
});

test('a tool the agent has no access to is refused exactly like an unknown one, and is not listed', async () => {
  const { s } = await setup({ actions: ['total'], resources: ['saved'] });
  const baseline = await s.call('no-such-tool');
  assert.deepEqual((await s.client.listTools()).tools.map((t) => t.name), ['total', CHANGES_TOOL]);
  for (const name of ['deposit', 'setGoal', 'reset', ...HOSTILE_NAMES]) assert.deepEqual(await s.call(name, {}), baseline, name.slice(0, 40));
  assert.equal(outputOf(await s.call('total')), 0);
  await s.close();
});

test('an agent whose session ended before it was served sees empty lists, no identity, and every call refused', async () => {
  const { s, base, app, ends } = await setup(null);
  assert.deepEqual(s.client.getServerVersion(), { name: 'oad-app', version: '0.0.0' });
  assert.equal(s.client.getInstructions(), 'This agent holds no access to this app.');
  assert.deepEqual((await s.client.listTools()).tools, []);
  assert.deepEqual((await s.client.listResources()).resources, []);
  const baseline = await s.call('no-such-tool');
  for (const name of [...SAVINGS_TOOLS, ...HOSTILE_NAMES]) assert.deepEqual(await s.call(name, { amount: 1 }), baseline);
  for (const uri of [...['manifest', 'explanation', 'report', 'events', 'audit'].map((k) => `${base}/${k}`), ...SAVINGS_RESOURCES.map((n) => `${base}/state/${n}`)]) {
    const e = await rpcError(s.client.readResource({ uri }));
    assert.deepEqual(e.code, RESOURCE_NOT_FOUND, uri);
    const e2 = await rpcError(s.client.subscribeResource({ uri }));
    assert.deepEqual(e2.code, RESOURCE_NOT_FOUND, uri);
  }
  await app.invoke('deposit', { amount: 5 }, { surface: null });
  await app.settled();
  await ticks();
  assert.deepEqual(s.updates, []);
  assertNothingSensitive(s.sent);
  assert.deepEqual(ends, ['ended']);
  assert.equal(s.agent.ended, true);
  await s.close();
  assert.deepEqual(ends, ['ended'], 'the host is told once');
});

test('the person the agent acts for lends it nothing', async () => {
  // alice holds full access; the agent acting for her holds only total and saved.
  const { s, base } = await setup({ actions: ['total'], resources: ['saved'] });
  assert.deepEqual((await s.client.listTools()).tools.map((t) => t.name), ['total', CHANGES_TOOL]);
  const uris = (await s.client.listResources()).resources.map((r) => r.uri);
  assert.deepEqual(uris.filter((u) => u.includes('/state/')), [`${base}/state/saved`]);
  const baseline = await rpcError(s.client.readResource({ uri: `${base}/state/nothing` }));
  for (const name of ['goal', 'remaining', 'pin', 'memo']) {
    assert.deepEqual(await rpcError(s.client.readResource({ uri: `${base}/state/${name}` })), baseline);
  }
  assert.deepEqual(errorOf(await s.call('deposit', { amount: 1 })), REFUSAL);
  // Its manifest lists only what it may use.
  const manifest = JSON.parse(await readText(s.client, `${base}/manifest`));
  assert.deepEqual(manifest.tools.map((t: { name: string }) => t.name), ['total']);
  assert.deepEqual(manifest.resources.map((r: { name: string }) => r.name), ['saved']);
  await s.close();
});

test('resource URIs are matched exactly; anything else is refused like an unknown one', async () => {
  const { s, base, app } = await setup();
  const baseline = await rpcError(s.client.readResource({ uri: `${base}/state/nothing` }));
  assert.deepEqual(baseline, { code: RESOURCE_NOT_FOUND, message: 'MCP error -32002: Resource not found.' });
  const inst = encodeURIComponent(app.ref.instance);
  const hostile = [
    `oad://com.example.other/${inst}/state/goal`,
    `oad://com.example.savings/other-instance/state/goal`,
    `oad://com.example.savings//state/goal`,
    `${base}/state/pin`,
    `${base}/state/memo`,
    `${base}/state/coins`,
    `${base}/state/piggy.coins`,
    `${base}/parts/piggy/state/coins`,
    `${base}/state/../state/goal`,
    `${base}/state/goal/..`,
    `${base}/state/goal/`,
    `${base}/state/%2E%2E/goal`,
    `${base}/manifest/../state/pin`,
    `${base}/state/%67oal`,
    `${base}/state/%2567oal`,
    `${base}/state/goal%00`,
    `${base}/state/goal?x=1`,
    `${base}/state/goal#x`,
    `${base}/state/Goal`,
    `${base}/STATE/goal`,
    `OAD://com.example.savings/${inst}/state/goal`,
    `oad://COM.EXAMPLE.SAVINGS/${inst}/state/goal`,
    `oad://com.example.savings:80/${inst}/state/goal`,
    `oad://user@com.example.savings/${inst}/state/goal`,
    `oad:/com.example.savings/${inst}/state/goal`,
    `oad://com.example.savings/${inst.toUpperCase()}/state/goal`,
    `${base}/state/__proto__`,
    `${base}/state/constructor`,
    `${base}/state/toString`,
    `${base}/state/`,
    `${base}/state`,
    `${base}/`,
    base,
    `${base}/manifest/`,
    `${base}/Manifest`,
    `${base}/snapshot`,
    `${base}/state/${'g'.repeat(5000)}`,
    `${base}/state/goal`.padEnd(100_000, 'x'),
    '',
    'goal',
    'state/goal',
  ];
  for (const uri of hostile) {
    assert.deepEqual(await rpcError(s.client.readResource({ uri })), baseline, uri.slice(0, 120));
    assert.deepEqual(await rpcError(s.client.subscribeResource({ uri })), baseline, uri.slice(0, 120));
  }
  assertNothingSensitive(s.sent);
  await s.close();
});

test('oversized, deeply nested and malformed arguments are refused before anything runs', async () => {
  const { s, app } = await setup();
  const big = errorOf(await s.call('deposit', { amount: 1, note: 'x'.repeat(100_000) }));
  assert.equal(big.code, 'action.invalidInput');
  assert.match(big.message, /larger than/);
  let deep: unknown = 1;
  for (let i = 0; i < 5000; i++) deep = { a: deep };
  const nested = errorOf(await s.call('deposit', { amount: deep }));
  assert.equal(nested.code, 'action.invalidInput');
  assert.match(nested.message, /nested/);
  const wide = errorOf(await s.call('deposit', { amount: Array.from({ length: 20_000 }, () => 0) }));
  assert.equal(wide.code, 'action.invalidInput');
  assert.equal(errorOf(await s.call('deposit', { amount: '1' })).code, 'action.invalidInput');
  assert.equal(errorOf(await s.call('deposit', { amount: null })).code, 'action.invalidInput');
  assert.equal(errorOf(await s.call('deposit', { amount: [1] })).code, 'action.invalidInput');
  assert.deepEqual(app.read('saved'), { ok: true, value: 0 });
  // Arguments that are not an object are refused by the protocol layer itself.
  const notObject = await rpcError(s.client.request({ method: 'tools/call', params: { name: 'deposit', arguments: [1, 2] } } as never, (await import('@modelcontextprotocol/sdk/types.js')).CallToolResultSchema));
  assert.ok(notObject.code < 0);
  await s.close();
});

test('__proto__ keys in arguments stay data and pollute nothing', async () => {
  const { s, app } = await setup();
  const args = JSON.parse('{"amount": 2, "__proto__": {"polluted": true, "amount": 999}}') as Record<string, unknown>;
  const r = await s.call('deposit', args);
  // Either the key is dropped on the way in or the app refuses it as an unknown field; it is never a prototype.
  if (r.isError === true) assert.equal(errorOf(r).code, 'action.invalidInput');
  else assert.deepEqual(outputOf(r), { saved: 2, remaining: 98 });
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted'), false);
  const nested = await s.call('deposit', JSON.parse('{"amount": {"__proto__": {"valueOf": 1}}}'));
  assert.equal(errorOf(nested).code, 'action.invalidInput');
  assert.ok(app.read('saved').ok);
  await s.close();
});

test('access taken away mid-session ends it: nothing more is served, the host is told, and access given again revives nothing', async () => {
  const { s, base, app, host, agent, asAlice, ends } = await setup({ actions: ['deposit', 'total'], resources: ['saved'] });
  await s.client.subscribeResource({ uri: `${base}/state/saved` });
  await s.client.subscribeResource({ uri: `${base}/events` });
  await app.invoke('deposit', { amount: 1 }, asAlice);
  await app.settled();
  await ticks();
  assert.deepEqual([...s.updates].sort(), [`${base}/events`, `${base}/state/saved`]);
  s.updates.length = 0;

  assert.ok(app.undelegate(agent).ok);
  // The next request reflects it without any refresh.
  assert.deepEqual((await s.client.listTools()).tools, []);
  assert.deepEqual((await s.client.listResources()).resources, []);
  assert.deepEqual(errorOf(await s.call('deposit', { amount: 1 })), REFUSAL);
  assert.equal((await rpcError(s.client.readResource({ uri: `${base}/state/saved` }))).code, RESOURCE_NOT_FOUND);
  assert.equal((await rpcError(s.client.readResource({ uri: `${base}/events` }))).code, RESOURCE_NOT_FOUND);
  assert.deepEqual(ends, ['ended']);

  await app.invoke('deposit', { amount: 1 }, asAlice);
  await app.settled();
  await ticks();
  assert.deepEqual(s.updates, [], 'no notification after the session ended');
  assert.ok(s.listChanges.includes('tools') && s.listChanges.includes('resources'));

  // Access given again does not revive the session, the adapter or its subscriptions.
  delegate(app, agent, { actions: ['deposit'], resources: ['saved'] });
  s.agent.refresh();
  await app.invoke('deposit', { amount: 1 }, asAlice);
  await app.settled();
  await ticks();
  assert.deepEqual(s.updates, []);
  assert.deepEqual((await s.client.listTools()).tools, []);
  assert.deepEqual(errorOf(await s.call('deposit', { amount: 1 })), REFUSAL);
  assert.deepEqual(ends, ['ended']);
  await s.close();

  // A new session and a new adapter serve the new access.
  const again = await connect({ host, app: await loadAgent(host, app, agent) });
  assert.deepEqual((await again.client.listTools()).tools.map((t) => t.name), ['deposit', CHANGES_TOOL]);
  await again.close();
});

test('access that runs out and is given again before the next request ends the session all the same', async () => {
  const { s, base, app, clock, agent, asAlice, ends } = await setup({ actions: ['deposit', 'total'], resources: ['saved'], expiresAt: '2026-03-02T10:00:00Z' });
  await s.client.subscribeResource({ uri: `${base}/state/saved` });
  assert.deepEqual((await s.client.listTools()).tools.map((t) => t.name), ['deposit', 'total', CHANGES_TOOL]);
  // Past the expiry, with nothing touching the agent's session, and access given again.
  clock.advance(2 * 60 * 60 * 1000);
  await ticks();
  // The runtime ended the session when its access ran out and said so: the host is told without any request.
  assert.deepEqual(ends, ['ended']);
  assert.equal(s.agent.ended, true);
  assert.ok(s.listChanges.includes('tools') && s.listChanges.includes('resources'));
  delegate(app, agent, { actions: ['deposit', 'total', 'reset'], resources: ['saved'] });
  s.agent.refresh();
  await app.invoke('deposit', { amount: 5 }, asAlice);
  await app.settled();
  await ticks();
  assert.deepEqual(s.updates, [], 'no notification once the session ended');
  assert.deepEqual(ends, ['ended']);
  assert.deepEqual((await s.client.listTools()).tools, []);
  assert.deepEqual((await s.client.listResources()).resources, []);
  assert.deepEqual(errorOf(await s.call('total')), REFUSAL);
  assert.equal((await rpcError(s.client.readResource({ uri: `${base}/state/saved` }))).code, RESOURCE_NOT_FOUND);
  await s.close();
});

test('narrowing access mid-session stops notifications for the entry no longer readable', async () => {
  const { s, base, app, host, agent, grant, asAlice, ends } = await setup({ actions: ['deposit'], resources: ['saved', 'remaining'] });
  await s.client.subscribeResource({ uri: `${base}/state/saved` });
  await s.client.subscribeResource({ uri: `${base}/state/remaining` });
  // The narrower access is given before the wider one is taken, so the agent holds access throughout.
  delegate(app, agent, { actions: ['deposit'], resources: ['remaining'] });
  host.grants.revoke(grant.id, alice);
  s.agent.refresh();
  await ticks();
  await app.invoke('deposit', { amount: 3 }, asAlice);
  await app.settled();
  await ticks();
  assert.deepEqual(s.updates, [`${base}/state/remaining`]);
  assert.deepEqual(ends, []);
  await s.close();
});

test('expiry takes effect without any signal from the host', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, savings());
  const agent = agentFor(alice);
  const session = await agentSession(host, app, agent, { expiresAt: '2026-03-02T10:00:00Z' });
  const ends: EndReason[] = [];
  const s = await connect({ host, app: session, onEnd: (r) => ends.push(r) });
  assert.equal((await s.client.listTools()).tools.length, SAVINGS_TOOLS.length + 1, "the surface's tools and host_changes");
  clock.advance(60 * 60 * 1000);
  assert.deepEqual((await s.client.listTools()).tools, []);
  assert.deepEqual(errorOf(await s.call('total')), REFUSAL);
  assert.deepEqual(ends, ['ended']);
  await s.close();
});

test('events the surface does not list, and their payloads, never reach the agent', async () => {
  const { s, base, asAlice, app } = await setup();
  await s.client.subscribeResource({ uri: `${base}/events` });
  await app.invoke('deposit', { amount: 4 }, asAlice);
  await app.settled();
  await ticks();
  const events = JSON.parse(await readText(s.client, `${base}/events`));
  assert.deepEqual(events.events.map((e: { name: string }) => e.name), ['deposited']);
  assert.deepEqual(Object.keys(events.events[0]).sort(), ['at', 'name', 'seq']);
  assertNothingSensitive(s.sent);
  await s.close();
});

test('nothing sensitive appears in any list, read, notification or error over a whole session', async () => {
  const { s, base, asAlice, app } = await setup();
  await s.client.listTools();
  const { resources } = await s.client.listResources();
  for (const r of resources) await s.client.readResource({ uri: r.uri });
  await s.client.subscribeResource({ uri: `${base}/state/saved` });
  await s.client.subscribeResource({ uri: `${base}/events` });
  for (const name of SAVINGS_TOOLS) await s.call(name, { amount: 1, guess: 'x' });
  await s.call('checkPin', { guess: 'wrong' });
  await s.call('share');
  await app.invoke('setPin', { value: `${SECRET_PIN}-2` }, asAlice);
  await app.invoke('deposit', { amount: 4 }, asAlice);
  await app.settled();
  await ticks();
  for (const r of resources) await s.client.readResource({ uri: r.uri });
  assertNothingSensitive(s.sent);
  await s.close();
});

test('the principal is the host\'s, whatever the agent claims', async () => {
  const { s, host, app } = await setup({ actions: ['total'], resources: [] });
  // Arguments and metadata that claim another identity change nothing.
  const r = await s.client.request(
    { method: 'tools/call', params: { name: 'deposit', arguments: { amount: 1 }, _meta: { principal: { id: 'alice', kind: 'person' } } } } as never,
    (await import('@modelcontextprotocol/sdk/types.js')).CallToolResultSchema,
  );
  assert.equal(errorOf(r as never).code, 'action.forbidden');
  const records = host.audit.query({ app: app.ref, kind: 'action' }).filter((x) => x.principal?.id === 'agent-1');
  assert.ok(records.length > 0);
  assert.ok(records.every((x) => x.principal?.kind === 'agent' && x.surface === 'agent'));
  await s.close();
});

test("createAgentServer takes only an agent's own session", async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings());
  const session = await agentSession(host, app, agentFor(alice), { actions: ['total'], resources: [] });
  assert.throws(() => createAgentServer({ host, app }), TypeError, "a person's handle is refused");
  assert.throws(() => createAgentServer({ host, app: { ...session, session: { ...session.session, principal: { id: '', kind: 'agent', roles: [], onBehalfOf: null } } } as never }), TypeError);
  assert.throws(() => createAgentServer({ host, app: session, limits: { pageSize: 0 } }), TypeError);
  assert.throws(() => createAgentServer({ host, app: session, limits: { nope: 1 } as never }), TypeError);
  assert.throws(() => createAgentServer({ host, app: session, confirmation: 'yes' as never }), TypeError);
  assert.throws(() => createAgentServer({ host, app: session, confirmation: { mode: 'ask', timeoutMs: 5 } as never }), TypeError);
  assert.throws(() => createAgentServer({ host, app: session, confirmation: { mode: 'nope' } as never }), TypeError);
  assert.throws(() => createAgentServer({ host, app: session, onEnd: 'no' as never }), TypeError);
  const s = await connect({ host, app: session });
  assert.deepEqual((await s.client.listTools()).tools.map((t) => t.name), ['total', CHANGES_TOOL]);
  await s.close();
});

test('concurrent calls beyond the limit are refused, and refusal records are bounded', async () => {
  let release: (v: boolean) => void = () => {};
  const gate = new Promise<boolean>((r) => {
    release = r;
  });
  const { host } = makeHost({ confirm: () => gate });
  const app = await loadOk(host, savings());
  const session = await agentSession(host, app, agentFor(alice));
  const s = await connect({ host, app: session, confirmation: 'ask', limits: { maxConcurrentCalls: 1, maxRefusalRecords: 5 } });
  const first = s.call('reset');
  await ticks();
  const second = errorOf(await s.call('total'));
  assert.match(second.message, /calls in progress/);
  release(true);
  assert.equal((await first).isError, undefined);
  assert.equal(outputOf(await s.call('total')), 0);
  const before = host.audit.query({ app: app.ref }).length;
  for (let i = 0; i < 50; i++) await s.call(`probe${i}`);
  const added = host.audit.query({ app: app.ref }).length - before;
  assert.equal(added, 6, 'five refusals and one note that further refusals are not recorded');
  await s.close();
});

test('changes to entries the agent cannot read send no notification, even to a subscriber of others', async () => {
  const { s, base, app, asAlice } = await setup({ actions: ['total'], resources: ['saved'] });
  await s.client.subscribeResource({ uri: `${base}/state/saved` });
  await app.invoke('setPin', { value: 'another-code-0000' }, asAlice);
  await app.invoke('setMemo', { text: 'another note' }, asAlice);
  await app.invoke('setGoal', { amount: 900 }, asAlice);
  await app.settled();
  await ticks();
  // goal and remaining changed too, but this agent may read only saved, which did not change.
  assert.deepEqual(s.updates, []);
  assert.ok(!s.sent.some((m) => m.includes('/state/pin') || m.includes('/state/memo') || m.includes('/state/goal') || m.includes('/state/remaining')));
  await app.invoke('deposit', { amount: 1 }, asAlice);
  await app.settled();
  await ticks();
  assert.deepEqual(s.updates, [`${base}/state/saved`]);
  await s.close();
});

test('a narrow agent gets no explanation, a reduced report, and nothing of the definition it may not use', async () => {
  const { s, base, app, session, asAlice } = await setup({ actions: ['deposit'], resources: ['saved'] });
  const uris = (await s.client.listResources()).resources.map((r) => r.uri);
  assert.ok(!uris.includes(`${base}/explanation`));
  const unknown = await rpcError(s.client.readResource({ uri: `${base}/nothing` }));
  assert.deepEqual(await rpcError(s.client.readResource({ uri: `${base}/explanation` })), unknown);
  assert.deepEqual(await rpcError(s.client.subscribeResource({ uri: `${base}/explanation` })), unknown);
  const report = JSON.parse(await readText(s.client, `${base}/report`)) as { ok: boolean; items: Record<string, unknown>[] };
  assert.equal(report.ok, session.report.ok);
  assert.equal(report.items.length, session.report.items.length);
  for (const item of report.items) assert.deepEqual(Object.keys(item).sort(), ['kind', 'name', 'status']);
  assert.deepEqual(Object.keys(report).sort(), ['items', 'ok']);

  // A whole session: list, read and subscribe to everything, call every tool and hostile names, let others act.
  await s.client.listTools();
  for (const r of (await s.client.listResources()).resources) await s.client.readResource({ uri: r.uri });
  await s.client.subscribeResource({ uri: `${base}/state/saved` });
  await s.client.subscribeResource({ uri: `${base}/events` });
  // Names the agent itself sends come back in its own refusal records, so only names it never sent are looked for.
  for (const name of [...SAVINGS_TOOLS, 'no-such-tool']) await s.call(name, { amount: 1, guess: 'x' });
  await app.invoke('deposit', { amount: 4 }, asAlice);
  await app.invoke('notifyMemo', {}, asAlice);
  await app.settled();
  await ticks();
  for (const r of (await s.client.listResources()).resources) await s.client.readResource({ uri: r.uri });
  assertNothingSensitive(s.sent);
  for (const m of s.sent) {
    assert.ok(!m.includes(INITIAL_PIN) && !m.includes(INITIAL_MEMO), `an initial value reached the narrow agent: ${m.slice(0, 200)}`);
    for (const hidden of ['tidy', 'archive', 'reveal', 'setPin', 'setMemo', 'the code is']) assert.ok(!m.includes(hidden), `${hidden} reached the narrow agent: ${m.slice(0, 200)}`);
  }
  await s.close();
});

test('a full-access agent gets the explanation, without sensitive initial values, and the report as it is', async () => {
  const { s, base, session } = await setup();
  const md = await readText(s.client, `${base}/explanation`);
  assert.ok(!md.includes(INITIAL_PIN));
  assert.match(md, /not shown because the entry is sensitive/);
  assert.deepEqual(JSON.parse(await readText(s.client, `${base}/report`)), JSON.parse(JSON.stringify(session.report)));
  await s.close();
});

test('access that lists every action the definition has today is not full access', async () => {
  // A list does not cover an action a later version adds; only access to every action is full access.
  const every = Object.keys((savings() as unknown as { actions: Record<string, unknown> }).actions);
  const { s, base, session } = await setup({ actions: every, resources: '*' });
  assert.deepEqual((await s.client.listTools()).tools.map((t) => t.name), [...SAVINGS_TOOLS, CHANGES_TOOL], 'every tool of the surface is usable');
  const uris = (await s.client.listResources()).resources.map((r) => r.uri);
  assert.ok(!uris.includes(`${base}/explanation`));
  const unknown = await rpcError(s.client.readResource({ uri: `${base}/nothing` }));
  assert.deepEqual(await rpcError(s.client.readResource({ uri: `${base}/explanation` })), unknown);
  const report = JSON.parse(await readText(s.client, `${base}/report`)) as { ok: boolean; items: Record<string, unknown>[] };
  assert.notDeepEqual(report, JSON.parse(JSON.stringify(session.report)));
  for (const item of report.items) assert.deepEqual(Object.keys(item).sort(), ['kind', 'name', 'status']);
  await s.close();
});

/** An agent of a member, given all of the member's default access, which the grant store holds as a list. */
async function memberAgent() {
  const { host } = makeHost();
  const app = await loadOk(host, savings());
  host.admit(app.ref, bob);
  const member = await loadOk(host, savings(), bob, app.ref.instance);
  const agent = agentFor(bob, 'agent-of-bob');
  delegate(member, agent);
  const session = await loadAgent(host, app, agent);
  const s = await connect({ host, app: session });
  const base = `oad://com.example.savings/${encodeURIComponent(app.ref.instance)}`;
  return { host, app, session, s, base };
}

test("an agent given all of a member's default access holds full access, as the runtime says, and is served the explanation", async () => {
  const { host, app, session, s, base } = await memberAgent();
  assert.equal(session.fullAccess, true);
  const uris = (await s.client.listResources()).resources.map((r) => r.uri);
  assert.ok(uris.includes(`${base}/explanation`));
  const md = await readText(s.client, `${base}/explanation`);
  assert.match(md, /not shown because the entry is sensitive/);
  assert.ok(!md.includes(INITIAL_PIN));
  assertNothingSensitive(s.sent);
  // Read at the moment of use: once the member's access is narrowed to a list, so is the agent's, and the explanation goes.
  host.admit(app.ref, bob, { actions: ['deposit'] });
  await ticks();
  assert.equal(session.ended, false);
  assert.equal(session.fullAccess, false);
  const unknown = await rpcError(s.client.readResource({ uri: `${base}/nothing` }));
  assert.ok(!(await s.client.listResources()).resources.some((r) => r.uri === `${base}/explanation`));
  assert.deepEqual(await rpcError(s.client.readResource({ uri: `${base}/explanation` })), unknown);
  await s.close();
});

test('once the session of an agent with full access ended, the explanation is not served', async () => {
  const { session, s, base } = await memberAgent();
  const unknown = await rpcError(s.client.readResource({ uri: `${base}/nothing` }));
  assert.ok((await readText(s.client, `${base}/explanation`)).length > 0);
  await session.dispose();
  await ticks();
  assert.equal(session.fullAccess, false);
  assert.deepEqual((await s.client.listResources()).resources, []);
  const refused = await rpcError(s.client.readResource({ uri: `${base}/explanation` }));
  assert.deepEqual(refused, unknown);
  await s.close();
});

test('a derived entry that reads a sensitive entry is neither listed nor read', async () => {
  const { s, base, session } = await setup();
  const uris = (await s.client.listResources()).resources.map((r) => r.uri);
  assert.ok(!uris.includes(`${base}/state/pinCopy`));
  const unknown = await rpcError(s.client.readResource({ uri: `${base}/state/nothing` }));
  assert.deepEqual(await rpcError(s.client.readResource({ uri: `${base}/state/pinCopy` })), unknown);
  assert.deepEqual(await rpcError(s.client.subscribeResource({ uri: `${base}/state/pinCopy` })), unknown);
  // The session refuses it too.
  assert.equal(session.read('pinCopy').ok, false);
  assertNothingSensitive(s.sent);
  await s.close();
});

test('a session ended by the host is served no more, and the host is told', async () => {
  const { s, base, session, app, ends } = await setup();
  await s.client.subscribeResource({ uri: `${base}/state/saved` });
  await session.dispose();
  assert.deepEqual((await s.client.listTools()).tools, []);
  assert.deepEqual((await s.client.listResources()).resources, []);
  assert.deepEqual(errorOf(await s.call('total')), REFUSAL);
  assert.equal((await rpcError(s.client.readResource({ uri: `${base}/state/saved` }))).code, RESOURCE_NOT_FOUND);
  await app.invoke('deposit', { amount: 1 }, { surface: null });
  await app.settled();
  await ticks();
  assert.deepEqual(s.updates, []);
  assert.deepEqual(ends, ['ended']);
  await s.close();
  assert.deepEqual(ends, ['ended']);
});

test('closing the adapter tells the host once', async () => {
  const { s, ends } = await setup();
  await s.close();
  assert.deepEqual(ends, ['closed']);
  assert.equal(s.agent.ended, true);
});
