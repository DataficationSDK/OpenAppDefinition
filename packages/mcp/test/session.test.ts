import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESOURCE_NOT_FOUND } from '../src/index.ts';
import {
  SAVINGS_RESOURCES,
  SAVINGS_TOOLS,
  SECRET_PIN,
  agentFor,
  alice,
  connect,
  delegate,
  errorOf,
  loadOk,
  makeHost,
  outputOf,
  readText,
  rpcError,
  savings,
  ticks,
} from './helpers.ts';

async function setup(spec: { actions: '*' | string[]; resources: '*' | string[] } = { actions: '*', resources: '*' }) {
  const { host, clock } = makeHost();
  const app = await loadOk(host, savings());
  const agent = agentFor(alice);
  const grant = delegate(host, app, agent, spec);
  const s = await connect({ host, app, principal: agent });
  const base = `oad://com.example.savings/${encodeURIComponent(app.ref.instance)}`;
  return { host, clock, app, agent, grant, s, base };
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
  assert.deepEqual(tools.map((t) => t.name), SAVINGS_TOOLS);
  const deposit = tools.find((t) => t.name === 'deposit')!;
  assert.equal(deposit.inputSchema.type, 'object');
  assert.deepEqual(Object.keys(deposit.inputSchema.properties ?? {}), ['amount']);
  assert.equal(deposit.outputSchema?.type, 'object', 'an object output gets an output schema');
  assert.deepEqual(deposit.outputSchema?.['required'], ['saved', 'remaining']);
  const total = tools.find((t) => t.name === 'total')!;
  assert.equal(total.outputSchema, undefined, 'a number output is returned as text');
  const reset = tools.find((t) => t.name === 'reset')!;
  assert.match(reset.description ?? '', /A person must confirm each call/);
  assert.match(reset.description ?? '', /cannot ask for that/);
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
  assert.equal(app.read('goal', { principal: alice }).ok, true);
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
  assert.ok((await app.invoke('setPin', { value: SECRET_PIN }, { principal: alice, surface: null })).ok);
  const e = errorOf(await s.call('checkPin', { guess: 'nope' }));
  assert.equal(e.code, 'pin.wrong');
  assert.doesNotMatch(e.message, /7319/);
  assert.match(e.message, /withheld/);
  assert.ok(!s.sent.some((m) => m.includes('7319')));
  await s.close();
});

test('lists state resources and the fixed resources, and reads them', async () => {
  const { s, base, app } = await setup();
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

  const manifest = JSON.parse(await readText(s.client, `${base}/manifest`));
  assert.equal(manifest.oadAgentManifest, '0.1');
  assert.equal(manifest.id, 'com.example.savings');
  assert.deepEqual(manifest.tools.map((t: { name: string }) => t.name), SAVINGS_TOOLS);
  assert.deepEqual(manifest.resources.map((r: { name: string }) => r.name), SAVINGS_RESOURCES);
  assert.deepEqual(manifest.grants, [{ request: 'tellMe', kind: 'capability', capability: 'notify', contract: 'org.openappdefinition.core:notify', scopes: ['notify.self'], issuedAt: '2026-03-02T09:00:00Z' }]);
  assert.ok(!JSON.stringify(manifest.grants).includes('"id"'), 'held grants carry no grant ids');

  const md = await readText(s.client, `${base}/explanation`);
  assert.match(md, /^# App: .Savings./);
  const report = JSON.parse(await readText(s.client, `${base}/report`));
  assert.deepEqual(report, JSON.parse(JSON.stringify(app.report)));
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
  await app.invoke('deposit', { amount: 10 }, { principal: alice, surface: null });
  await app.settled();
  await ticks();
  assert.deepEqual([...s.updates].sort(), [`${base}/events`, `${base}/state/remaining`, `${base}/state/saved`]);
  const notes = s.sent.filter((m) => m.includes('notifications/resources/updated'));
  for (const n of notes) assert.deepEqual(Object.keys(JSON.parse(n).params), ['uri']);
  s.updates.length = 0;
  await s.client.unsubscribeResource({ uri: `${base}/state/saved` });
  await app.invoke('setGoal', { amount: 500 }, { principal: alice, surface: null });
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
  delegate(host, app, agent, { actions: '*', resources: '*' });
  const s = await connect({ host, app, principal: agent, limits: { maxEvents: 3 } });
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
  delegate(host, app, agent, { actions: '*', resources: '*' });
  const s = await connect({ host, app, principal: agent, limits: { pageSize: 3 } });
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const r = await s.client.listTools(cursor === undefined ? {} : { cursor });
    assert.ok(r.tools.length <= 3);
    names.push(...r.tools.map((t) => t.name));
    cursor = r.nextCursor;
  } while (cursor !== undefined);
  assert.deepEqual(names, SAVINGS_TOOLS);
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
  delegate(host, app, agent, { actions: '*', resources: '*' });
  const s = await connect({ host, app, principal: agent });
  assert.deepEqual((await s.client.listTools()).tools, []);
  const uris = (await s.client.listResources()).resources.map((r) => r.uri);
  assert.equal(uris.length, 5);
  assert.ok(uris.every((u) => !u.includes('/state/')));
  assert.equal(errorOf(await s.call('deposit', { amount: 1 })).code, 'action.forbidden');
  await s.close();
});
