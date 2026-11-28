import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DelegationSpec } from '@openappdefinition/runtime';
import { actionNameOf, CHANGES_TOOL, RESOURCE_NOT_FOUND, toolNameOf } from '../src/index.ts';
import {
  SAVINGS_RESOURCES,
  SAVINGS_TOOLS,
  SECRET_PIN,
  agentFor,
  agentSession,
  alice,
  connect,
  errorOf,
  loadOk,
  makeHost,
  outputOf,
  readText,
  rpcError,
  savings,
  ticks,
} from './helpers.ts';

async function setup(spec?: DelegationSpec) {
  const { host, clock } = makeHost();
  const app = await loadOk(host, savings());
  const agent = agentFor(alice);
  const session = await agentSession(host, app, agent, spec);
  const s = await connect({ host, app: session });
  const base = `oad://com.example.savings/${encodeURIComponent(app.ref.instance)}`;
  return { host, clock, app, agent, session, s, base };
}

test('identifies the app and carries its instructions', async () => {
  const { s } = await setup();
  assert.deepEqual(s.client.getServerVersion(), { name: 'com.example.savings', version: '1.2.0' });
  const instructions = s.client.getInstructions() ?? '';
  assert.match(instructions, /^Savings: Tracks money set aside\./);
  assert.match(instructions, /Use deposit to add money/);
  const caps = s.client.getServerCapabilities();
  assert.deepEqual(caps?.tools, { listChanged: true });
  assert.deepEqual(caps?.resources, { subscribe: true, listChanged: true });
  assert.equal(caps?.prompts, undefined);
  assert.equal(caps?.completions, undefined);
  assert.equal(caps?.logging, undefined);
  await s.close();
});

test('lists the tools of the agent surface with their schemas', async () => {
  const { s } = await setup();
  const { tools } = await s.client.listTools();
  assert.deepEqual(tools.map((t) => t.name), [...SAVINGS_TOOLS, CHANGES_TOOL]);
  const deposit = tools.find((t) => t.name === 'deposit')!;
  assert.equal(deposit.inputSchema.type, 'object');
  assert.deepEqual(Object.keys(deposit.inputSchema.properties ?? {}), ['amount']);
  assert.equal(deposit.outputSchema?.type, 'object', 'an object output gets an output schema');
  assert.deepEqual(deposit.outputSchema?.['required'], ['saved', 'remaining']);
  const total = tools.find((t) => t.name === 'total')!;
  assert.equal(total.outputSchema, undefined, 'a number output is returned as text');
  const reset = tools.find((t) => t.name === 'reset')!;
  assert.match(reset.description ?? '', /A person must confirm each call/);
  assert.match(reset.description ?? '', /does not ask for that/);
  const setGoal = tools.find((t) => t.name === 'setGoal')!;
  assert.match(setGoal.description ?? '', /allowed only when/);
  await s.close();
});

test('calls a tool through the app and returns structured content for object outputs', async () => {
  const { s, app } = await setup();
  const r = await s.call('deposit', { amount: 30 });
  assert.deepEqual(r.structuredContent, { saved: 30, remaining: 70 });
  assert.deepEqual(outputOf(r), { saved: 30, remaining: 70 });
  // The SDK client's own output validation accepts it too.
  const viaClient = await s.client.callTool({ name: 'deposit', arguments: { amount: 5 } });
  assert.deepEqual(viaClient.structuredContent, { saved: 35, remaining: 65 });
  assert.deepEqual(outputOf(await s.call('total')), 35);
  const nothing = await s.call('setGoal', { amount: 200 });
  assert.equal(outputOf(nothing), null);
  assert.equal(nothing.structuredContent, undefined);
  assert.deepEqual(app.read('goal'), { ok: true, value: 200 });
  await s.close();
});

test('returns failures as tool errors with the stable code and message', async () => {
  const { s } = await setup();
  assert.deepEqual(errorOf(await s.call('setGoal', { amount: -1 })).code, 'action.forbidden');
  assert.deepEqual(errorOf(await s.call('failPlain')), { code: 'demo.failed', message: 'plain failure' });
  const wrong = errorOf(await s.call('deposit', { amount: 'five' }));
  assert.equal(wrong.code, 'action.invalidInput');
  assert.equal(errorOf(await s.call('deposit', {})).code, 'action.invalidInput');
  assert.equal(errorOf(await s.call('deposit', { amount: 1, extra: true })).code, 'action.invalidInput');
  await s.close();
});

test('withholds an error message computed from a sensitive value', async () => {
  const { s, app } = await setup();
  assert.ok((await app.invoke('setPin', { value: SECRET_PIN }, { surface: null })).ok);
  const e = errorOf(await s.call('checkPin', { guess: 'nope' }));
  assert.equal(e.code, 'pin.wrong');
  // The message was computed from the sensitive `pin`, which this agent cannot read: the host's own words replace it.
  assert.doesNotMatch(e.message, /7319/);
  assert.notEqual(e.message, '');
  assert.ok(!s.sent.some((m) => m.includes('7319')));
  await s.close();
});

test('lists state resources and the fixed resources, and reads them', async () => {
  const { s, base, app, session } = await setup();
  const { resources } = await s.client.listResources();
  const uris = resources.map((r) => r.uri);
  assert.deepEqual(uris, [
    `${base}/manifest`,
    `${base}/explanation`,
    `${base}/report`,
    `${base}/events`,
    `${base}/audit`,
    ...SAVINGS_RESOURCES.map((n) => `${base}/state/${n}`),
  ]);
  assert.equal(resources.find((r) => r.name === 'remaining')?.description, 'What is left to save. (Computed from other state.)');
  assert.equal(await readText(s.client, `${base}/state/goal`), '100');
  await s.call('deposit', { amount: 25 });
  assert.equal(await readText(s.client, `${base}/state/saved`), '25');
  assert.equal(await readText(s.client, `${base}/state/remaining`), '75');

  // An optional request is asked when the person is asked, not at load.
  assert.deepEqual(JSON.parse(await readText(s.client, `${base}/manifest`)).grants, []);
  await app.ask();
  const manifest = JSON.parse(await readText(s.client, `${base}/manifest`));
  assert.equal(manifest.oadAgentManifest, '0.2');
  assert.equal(manifest.id, 'com.example.savings');
  assert.deepEqual(manifest.tools.map((t: { name: string }) => t.name), SAVINGS_TOOLS);
  assert.deepEqual(manifest.resources.map((r: { name: string }) => r.name), SAVINGS_RESOURCES);
  assert.deepEqual(manifest.grants, [{ request: 'tellMe', kind: 'capability', capability: 'notify', contract: 'org.openappdefinition.core:notify', scopes: ['notify.self'], issuedAt: '2026-03-02T09:00:00Z' }]);
  assert.ok(!JSON.stringify(manifest.grants).includes('"id"'), 'held grants carry no grant ids');

  const md = await readText(s.client, `${base}/explanation`);
  assert.match(md, /^# App: .Savings./);
  const report = JSON.parse(await readText(s.client, `${base}/report`));
  assert.deepEqual(report, JSON.parse(JSON.stringify(session.currentReport())), "the agent's own session's report as it stands now, in full for full access");
  // The request asked after load shows where it stands now, not where it stood at load.
  const tellMe = (r: { items: { kind: string; name: string; status: string }[] }) => r.items.find((i) => i.name === 'tellMe')?.status;
  assert.notEqual(tellMe(session.report), tellMe(report));
  assert.equal(tellMe(report), 'satisfied');
  const events = JSON.parse(await readText(s.client, `${base}/events`));
  assert.deepEqual(events.events.map((e: { name: string }) => e.name), ['deposited']);
  assert.equal(Object.hasOwn(events.events[0], 'payload'), false);
  const audit = JSON.parse(await readText(s.client, `${base}/audit`));
  assert.ok(audit.records.length > 0);
  assert.equal(audit.omitted, 0);
  const templates = await s.client.listResourceTemplates();
  assert.deepEqual(templates.resourceTemplates, []);
  await s.close();
});

test('notifies subscribers of committed changes to entries they may read, without values', async () => {
  const { s, base, app } = await setup();
  await s.client.subscribeResource({ uri: `${base}/state/saved` });
  await s.client.subscribeResource({ uri: `${base}/state/remaining` });
  await s.client.subscribeResource({ uri: `${base}/events` });
  await app.invoke('deposit', { amount: 10 }, { surface: null });
  await app.settled();
  await ticks();
  assert.deepEqual([...s.updates].sort(), [`${base}/events`, `${base}/state/remaining`, `${base}/state/saved`]);
  const notes = s.sent.filter((m) => m.includes('notifications/resources/updated'));
  for (const n of notes) assert.deepEqual(Object.keys(JSON.parse(n).params), ['uri']);
  s.updates.length = 0;
  await s.client.unsubscribeResource({ uri: `${base}/state/saved` });
  await app.invoke('setGoal', { amount: 500 }, { surface: null });
  await app.settled();
  await ticks();
  assert.deepEqual(s.updates, [`${base}/state/remaining`]);
  // The fixed descriptions do not send updates.
  const e = await rpcError(s.client.subscribeResource({ uri: `${base}/manifest` }));
  assert.equal(e.code, -32602);
  await s.close();
});

test('keeps a bounded list of recent events the surface lists', async () => {
  const { host, app } = await (async () => {
    const h = makeHost();
    return { host: h.host, app: await loadOk(h.host, savings()) };
  })();
  const agent = agentFor(alice);
  const session = await agentSession(host, app, agent);
  const s = await connect({ host, app: session, limits: { maxEvents: 3 } });
  const base = `oad://com.example.savings/${app.ref.instance}`;
  for (let i = 0; i < 5; i++) await s.call('deposit', { amount: 1 });
  const events = JSON.parse(await readText(s.client, `${base}/events`));
  assert.deepEqual(events.events.map((e: { seq: number }) => e.seq), [3, 4, 5]);
  assert.equal(events.dropped, 2);
  assert.ok(events.events.every((e: { name: string; at: string }) => e.name === 'deposited' && e.at === '2026-03-02T09:00:00Z'));
  await s.close();
});

test('pages long lists with strict cursors', async () => {
  const { host, app } = await (async () => {
    const h = makeHost();
    return { host: h.host, app: await loadOk(h.host, savings()) };
  })();
  const agent = agentFor(alice);
  const session = await agentSession(host, app, agent);
  const s = await connect({ host, app: session, limits: { pageSize: 3 } });
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const r = await s.client.listTools(cursor === undefined ? {} : { cursor });
    assert.ok(r.tools.length <= 3);
    names.push(...r.tools.map((t) => t.name));
    cursor = r.nextCursor;
  } while (cursor !== undefined);
  assert.deepEqual(names, [...SAVINGS_TOOLS, CHANGES_TOOL]);
  for (const bad of ['-1', '1.5', '01', 'abc', '99', ' 3', '3 ', '1e1', 'x'.repeat(5000)]) {
    const e = await rpcError(s.client.listTools({ cursor: bad }));
    assert.equal(e.code, -32602, bad);
    const e2 = await rpcError(s.client.listResources({ cursor: bad }));
    assert.equal(e2.code, -32602, bad);
  }
  assert.equal((await s.client.listResources({ cursor: '3' })).resources.length, 3);
  await s.close();
});

test('refuses an unknown resource with the resource-not-found code', async () => {
  const { s, base } = await setup();
  const e = await rpcError(s.client.readResource({ uri: `${base}/state/nothing` }));
  assert.equal(e.code, RESOURCE_NOT_FOUND);
  await s.close();
});

test('an app without an agent surface exposes nothing but its fixed descriptions', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings(null));
  const agent = agentFor(alice);
  const session = await agentSession(host, app, agent);
  const s = await connect({ host, app: session });
  assert.deepEqual((await s.client.listTools()).tools, []);
  const uris = (await s.client.listResources()).resources.map((r) => r.uri);
  assert.equal(uris.length, 5);
  assert.ok(uris.every((u) => !u.includes('/state/')));
  assert.equal(errorOf(await s.call('deposit', { amount: 1 })).code, 'action.forbidden');
  await s.close();
});

test('a derived entry that reads user is read for the agent', async () => {
  const { s, base, app } = await setup();
  assert.equal(await readText(s.client, `${base}/state/reader`), JSON.stringify('agent-1'));
  assert.deepEqual(app.read('reader'), { ok: true, value: 'alice' });
  await s.close();
});

test("serves a part's exported action, entry and event under names clients accept", async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings({ tools: { include: ['deposit', 'piggy.addCoin'] }, resources: { include: ['saved', 'piggy.coins'] }, events: { include: ['deposited', 'piggy.coinAdded'] } }));
  const session = await agentSession(host, app, agentFor(alice));
  const s = await connect({ host, app: session });
  const base = `oad://com.example.savings/${encodeURIComponent(app.ref.instance)}`;
  const { tools } = await s.client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['deposit', 'piggy-addCoin', CHANGES_TOOL]);
  assert.equal(toolNameOf('piggy.addCoin'), 'piggy-addCoin');
  assert.equal(toolNameOf('outer.inner.addCoin'), 'outer-inner-addCoin');
  assert.equal(actionNameOf('outer-inner-addCoin'), 'outer.inner.addCoin');
  for (const t of tools) assert.match(t.name, /^[A-Za-z0-9_-]{1,64}$/);
  await s.client.subscribeResource({ uri: `${base}/state/piggy.coins` });
  await s.client.subscribeResource({ uri: `${base}/events` });
  assert.deepEqual(outputOf(await s.call('piggy-addCoin')), 1);
  await ticks();
  assert.ok(s.updates.includes(`${base}/state/piggy.coins`));
  assert.ok(s.updates.includes(`${base}/events`));
  assert.equal(await readText(s.client, `${base}/state/piggy.coins`), '1');
  const events = JSON.parse(await readText(s.client, `${base}/events`));
  assert.deepEqual(events.events, [{ seq: 1, name: 'piggy.coinAdded', at: '2026-03-02T09:00:00Z' }]);
  // The dotted spelling is not a tool name here, and neither is any other spelling.
  for (const name of ['piggy.addCoin', 'piggy_addCoin', 'piggy--addCoin', 'Piggy-addCoin', 'piggy-coins', 'piggy-addcoin']) {
    assert.deepEqual(errorOf(await s.call(name)), { code: 'action.forbidden', message: 'this action is not available' }, name);
  }
  const manifest = JSON.parse(await readText(s.client, `${base}/manifest`));
  assert.deepEqual(manifest.tools.map((t: { name: string }) => t.name), ['deposit', 'piggy.addCoin']);
  await s.close();
});

test('a part action the agent access does not name is neither listed nor served', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings({ tools: { include: ['deposit', 'piggy.addCoin'] }, resources: { include: ['saved', 'piggy.coins'] } }));
  const session = await agentSession(host, app, agentFor(alice), { actions: ['deposit'], resources: ['saved'] });
  const s = await connect({ host, app: session });
  const base = `oad://com.example.savings/${encodeURIComponent(app.ref.instance)}`;
  assert.deepEqual((await s.client.listTools()).tools.map((t) => t.name), ['deposit', CHANGES_TOOL]);
  assert.deepEqual(errorOf(await s.call('piggy-addCoin')), { code: 'action.forbidden', message: 'this action is not available' });
  assert.equal((await rpcError(s.client.readResource({ uri: `${base}/state/piggy.coins` }))).code, RESOURCE_NOT_FOUND);
  await s.close();
});
