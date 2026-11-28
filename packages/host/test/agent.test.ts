import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { runApp } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { HeadlessPage, counterDefinition, countText, eventually, logger, openAllowing, raw, shape, tempDir, writeApp } from './helpers.ts';

async function started(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions> = {}, page = true): Promise<{ running: RunningApp; page: HeadlessPage | undefined; lines: string[] }> {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const { lines, log } = logger();
  const running = await runApp({ definition: path, data: join(dir, 'data'), agent: true, log, timeouts: { approvalMs: page ? 10_000 : 200 }, ...options });
  t.after(() => running.close());
  if (!page) {
    await running.ready;
    return { running, page: undefined, lines };
  }
  const p = await HeadlessPage.open(running.url);
  t.after(() => p.close());
  await p.ready();
  return { running, page: p, lines };
}

async function connect(t: Parameters<typeof tempDir>[0], running: RunningApp, token = running.agent!.token): Promise<Client> {
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  t.after(() => client.close());
  return client;
}

function text(result: unknown): string {
  return ((result as { content: { text: string }[] }).content[0] ?? { text: '' }).text;
}

test('an agent lists and calls tools on the instance the page is watching, and the page sees the change', async (t) => {
  const { running, page, lines } = await started(t);
  assert.ok(running.agent !== undefined);
  assert.match(running.agent.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  const client = await connect(t, running);
  const tools = (await client.listTools()).tools.map((x) => x.name).sort();
  assert.deepEqual(tools, ['bump', 'host_changes', 'reset'], 'exactly what the agent surface exposes, and the adapter\'s own host_changes');
  const resources = (await client.listResources()).resources.map((r) => r.name);
  assert.ok(resources.includes('count'));
  assert.ok(!resources.includes('pin'), 'a sensitive entry is not exposed');
  const r = await client.callTool({ name: 'bump', arguments: {} });
  assert.notEqual(r.isError, true, text(r));
  await page!.treeWhere((tree) => countText(tree) === 'Count 1');
  const hidden = await client.callTool({ name: 'spin', arguments: {} });
  assert.equal(hidden.isError, true);
  assert.ok(lines.some((l) => l.startsWith('an agent connected')));
  assert.ok(lines.every((l) => !l.includes(running.agent!.token)), 'the bearer token never reaches the log');
});

test("a call that needs confirmation is asked of the agent's person, in their page's tree: yes runs it, no refuses it", async (t) => {
  const { running, page } = await started(t);
  const client = await connect(t, running);
  await client.callTool({ name: 'bump', arguments: {} });
  await page!.treeWhere((tree) => countText(tree) === 'Count 1');

  const refused = client.callTool({ name: 'reset', arguments: {} });
  const asked = await page!.treeWhere((tree) => tree.questions.length === 1);
  const q = asked.questions[0]!;
  assert.equal(q.kind, 'agent');
  assert.equal(q.action, 'reset');
  assert.equal(page!.open().length, 0, 'the host puts no request of its own');
  assert.deepEqual(await page!.session!.answer(q.id, false), { ok: true });
  const no = await refused;
  assert.equal(no.isError, true);
  assert.match(text(no), /action\.declined/);
  assert.equal(countText(page!.tree()), 'Count 1');

  const allowed = client.callTool({ name: 'reset', arguments: {} });
  const again = await page!.treeWhere((tree) => tree.questions.length === 1);
  assert.deepEqual(await page!.session!.answer(again.questions[0]!.id, true), { ok: true });
  const yes = await allowed;
  assert.notEqual(yes.isError, true, text(yes));
  await page!.treeWhere((tree) => countText(tree) === 'Count 0');
});

test("with none of the person's pages connected a confirmation is declined at once", async (t) => {
  const { running } = await started(t, {}, false);
  assert.deepEqual(await running.ready, { ok: true });
  const client = await connect(t, running);
  const startedAt = Date.now();
  const r = await client.callTool({ name: 'reset', arguments: {} });
  assert.equal(r.isError, true);
  assert.match(text(r), /action\.declined/);
  assert.ok(Date.now() - startedAt < 10_000, 'refused without waiting for anyone');
});

test("an agent of a member acts for that member: its access comes from theirs, and only their pages are asked", async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const running = await runApp({ definition: path, data: join(dir, 'data'), agent: { for: 'ben', id: 'bens-helper', name: 'Helper' }, people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }] });
  t.after(() => running.close());
  assert.equal(running.agent?.for, 'ben');
  const ana = await openAllowing(running.people[0]!.urls['browser']!);
  t.after(() => ana.close());
  const ben = await HeadlessPage.open(running.people[1]!.urls['browser']!);
  t.after(() => ben.close());
  await ben.ready();
  const client = await connect(t, running);
  assert.notEqual((await client.callTool({ name: 'bump', arguments: {} })).isError, true);
  await ben.treeWhere((tree) => countText(tree) === 'Count 1');
  const pending = client.callTool({ name: 'reset', arguments: {} });
  const asked = await ben.treeWhere((tree) => tree.questions.length === 1);
  assert.equal(ana.tree().questions.length, 0, "the owner is never shown the member's question");
  await ben.session!.answer(asked.questions[0]!.id, true);
  assert.notEqual((await pending).isError, true);
  await assert.rejects(runApp({ definition: path, data: join(dir, 'other'), agent: { for: 'cy' }, people: [{ id: 'ana', name: 'Ana' }] }), /The agent's person must be one of the people\./);
});

test('a wrong or missing bearer token gets the same 404 as any unknown path', async (t) => {
  const { running } = await started(t, {}, false);
  const url = new URL(running.agent!.url);
  const port = Number(url.port);
  const reference = await raw(port, { path: '/' });
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } });
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const pageToken = new URL(running.url).pathname.split('/')[1]!;
  for (const auth of [undefined, 'Bearer wrong', `Bearer ${running.agent!.token}x`, `bearer ${running.agent!.token}`, running.agent!.token, `Bearer ${pageToken}`]) {
    const r = await raw(port, { method: 'POST', path: '/mcp', headers: auth === undefined ? headers : { ...headers, authorization: auth }, body });
    assert.deepEqual(shape(r), shape(reference), String(auth));
  }
  const foreign = await raw(port, { method: 'POST', path: '/mcp', headers: { ...headers, authorization: `Bearer ${running.agent!.token}`, origin: 'http://evil.example' }, body });
  assert.deepEqual(shape(foreign), shape(reference));
  const rebinding = await raw(port, { method: 'POST', path: '/mcp', headers: { ...headers, authorization: `Bearer ${running.agent!.token}`, host: `evil.example:${port}` }, body });
  assert.deepEqual(shape(rebinding), shape(reference));
  const wrongType = await raw(port, { method: 'POST', path: '/mcp', headers: { ...headers, 'content-type': 'text/plain', authorization: `Bearer ${running.agent!.token}` }, body });
  assert.equal(wrongType.status, 415);
  const ok = await raw(port, { method: 'POST', path: '/mcp', headers: { ...headers, authorization: `Bearer ${running.agent!.token}` }, body });
  assert.equal(ok.status, 200);
});

test('the delegation never exceeds the agent surface', async (t) => {
  const { running, lines } = await started(t, { agent: { tools: ['bump', 'spin', 'setPin', 'nope'], resources: ['count', 'pin'] } }, false);
  const client = await connect(t, running);
  assert.deepEqual((await client.listTools()).tools.map((x) => x.name), ['bump', 'host_changes']);
  const resources = (await client.listResources()).resources.map((r) => r.name);
  assert.ok(resources.includes('count'));
  assert.ok(!resources.includes('pin'));
  assert.ok(lines.some((l) => l.includes('left out')));
  const spin = await client.callTool({ name: 'setPin', arguments: { pin: '1234' } });
  assert.equal(spin.isError, true);
});

test('an app with no agent surface serves no agent and says so', async (t) => {
  const dir = tempDir(t);
  const def = counterDefinition();
  delete (def['surfaces'] as Record<string, unknown>)['agent'];
  const path = writeApp(dir, def);
  const { lines, log } = logger();
  const running = await runApp({ definition: path, data: join(dir, 'data'), agent: true, log, timeouts: { approvalMs: 100 } });
  t.after(() => running.close());
  assert.equal(running.agent, undefined);
  assert.ok(lines.some((l) => l.includes('no agent surface')));
});

test('the agent keeps the same delegated grant across runs when nothing changed', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const data = join(dir, 'data');
  const { loadSource, openAppData } = await import('../src/index.ts');
  const source = await loadSource({ definition: path, data });
  const held = async (): Promise<string[]> => {
    const store = await openAppData(source.dataDir, source.linked.definition.id);
    try {
      return store.grants.list({ kind: 'access', holder: 'local-agent', valid: true }).map((g) => g.id);
    } finally {
      await store.close();
    }
  };
  const ids: string[][] = [];
  for (let i = 0; i < 2; i++) {
    const running = await runApp({ definition: path, data, agent: true, timeouts: { approvalMs: 100 } });
    await running.ready;
    await running.close();
    ids.push(await held());
  }
  assert.deepEqual(ids[0], ids[1], 'one grant, reused across the first two runs');
  const running = await runApp({ definition: path, data, agent: { tools: ['bump'] }, timeouts: { approvalMs: 100 } });
  await running.ready;
  await running.close();
  const store = await openAppData(source.dataDir, source.linked.definition.id);
  try {
    const valid = store.grants.list({ kind: 'access', holder: 'local-agent', valid: true });
    assert.notEqual(valid[0]?.id, ids[0]![0], 'replaced when the lists changed');
    assert.equal(valid.length, 1);
    assert.deepEqual(valid[0]!.actions, ['bump']);
    assert.ok(valid[0]!.parent !== undefined, "derived from the person's own access");
  } finally {
    await store.close();
  }
});

test('when every agent session is taken, a new one replaces the one used least recently', async (t) => {
  const { running, lines } = await started(t, { limits: { agentSessions: 1 } }, false);
  const first = await connect(t, running);
  assert.notEqual((await first.callTool({ name: 'bump', arguments: {} })).isError, true);
  const second = await connect(t, running);
  assert.notEqual((await second.callTool({ name: 'bump', arguments: {} })).isError, true);
  await assert.rejects(first.callTool({ name: 'bump', arguments: {} }));
  assert.ok(lines.some((l) => l.includes('used least recently')));
});

test('changing whom the agent acts for between runs never closes the app: the earlier access is withdrawn and both people open', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const data = join(dir, 'data');
  const people = [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }];
  const { lines, log } = logger();
  const first = await runApp({ definition: path, data, people, agent: true, log });
  (await openAllowing(first.url)).close();
  assert.deepEqual(await first.ready, { ok: true });
  await first.close();
  const second = await runApp({ definition: path, data, people, agent: { for: 'ben' }, log });
  t.after(() => second.close());
  assert.deepEqual(await second.ready, { ok: true });
  assert.ok(!lines.some((l) => l.startsWith('error:')), lines.filter((l) => l.startsWith('error:')).join('\n'));
  assert.equal(second.agent?.for, 'ben');
  for (const id of ['ana', 'ben']) {
    const page = await HeadlessPage.open(second.people.find((p) => p.id === id)!.urls['browser']!);
    t.after(() => page.close());
    await page.ready();
  }
  const client = await connect(t, second);
  assert.equal(text(await client.callTool({ name: 'bump', arguments: {} })).includes('error'), false);
  await second.close();
  const { openAppData } = await import('../src/index.ts');
  const store = await openAppData(data, 'com.example.hostcounter');
  try {
    const ben = store.grants.list({ kind: 'access', holder: 'ben', valid: true }).find((g) => g.holder.kind === 'person');
    const agent = store.grants.list({ kind: 'access', holder: 'local-agent', valid: true });
    assert.equal(agent.length, 1, "the owner's earlier agent access is gone");
    assert.equal(agent[0]!.parent, ben?.id, "the agent's access comes from Ben's");
  } finally {
    await store.close();
  }
});

test("an agent whose person is dismissed during the run loses its connection and never serves again", async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const { lines, log } = logger();
  const running = await runApp({ definition: path, data: join(dir, 'data'), log, agent: { for: 'ben' }, people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }] });
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  assert.deepEqual(await running.ready, { ok: true });
  const client = await connect(t, running);
  assert.notEqual((await client.callTool({ name: 'bump', arguments: {} })).isError, true);
  running.dismiss('ben');
  await eventually(() => lines, (l) => l.includes("the agent's session ended, so its connection was closed"), 'the agent connection to close');
  await assert.rejects(client.callTool({ name: 'bump', arguments: {} }));
  const fresh = new Client({ name: 'test-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } });
  await assert.rejects(fresh.connect(transport), 'a new session is refused');
  const ana = await HeadlessPage.open(running.url);
  t.after(() => ana.close());
  await ana.ready();
  assert.equal(owner.status?.['state'], 'ready', 'the owner is untouched');
});

test('many initialize requests sent at once never make more agent sessions than the limit, at any moment', async (t) => {
  const { running, page, lines } = await started(t, { limits: { agentSessions: 2 } });
  const port = page!.port;
  const initialize = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'burst', version: '1.0.0' } } });
  const headers = { authorization: `Bearer ${running.agent!.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const answers = await Promise.all(Array.from({ length: 8 }, () => raw(port, { method: 'POST', path: '/mcp', headers, body: initialize })));
  // Each line that says an agent connected says how many sessions were open then.
  const open = lines.map((l) => /^an agent connected \((\d+) open\)$/.exec(l)).filter((m) => m !== null).map((m) => Number(m![1]));
  assert.ok(open.length > 0, lines.join("\n"));
  assert.ok(Math.max(...open) <= 2, `sessions open at once: ${open.join(', ')}`);
  // Of the sessions handed out, at most two still answer.
  const ids = answers.map((r) => r.headers['mcp-session-id']).filter((id): id is string => typeof id === 'string');
  const listed = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const notified = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });
  let alive = 0;
  for (const id of ids) {
    await raw(port, { method: 'POST', path: '/mcp', headers: { ...headers, 'mcp-session-id': id, 'mcp-protocol-version': '2025-03-26' }, body: notified });
    const r = await raw(port, { method: 'POST', path: '/mcp', headers: { ...headers, 'mcp-session-id': id, 'mcp-protocol-version': '2025-03-26' }, body: listed });
    if (r.status === 200) alive++;
  }
  assert.ok(alive <= 2, `${alive} sessions answer`);
  // Everyone who was refused heard why.
  for (const r of answers) assert.ok(r.status === 200 || r.status === 503, `${r.status} ${r.body}`);
  // A client connects normally afterwards.
  const client = await connect(t, running);
  assert.ok((await client.listTools()).tools.length > 0);
});
