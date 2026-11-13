import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { runApp } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { HeadlessPage, counterDefinition, countText, logger, raw, shape, tempDir, writeApp } from './helpers.ts';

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
  const req = await p.nextRequest('approve');
  await p.answer(req['id'], {});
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
  assert.deepEqual(tools, ['bump', 'reset'], 'exactly what the agent surface exposes');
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

test('a call that needs confirmation is asked of the page: yes runs it, no refuses it', async (t) => {
  const { running, page } = await started(t);
  const client = await connect(t, running);
  await client.callTool({ name: 'bump', arguments: {} });
  await page!.treeWhere((tree) => countText(tree) === 'Count 1');

  const refused = client.callTool({ name: 'reset', arguments: {} });
  const ask = await page!.nextRequest('confirm');
  const who = ask['principal'] as { kind: string; id: string; onBehalfOf: { id: string } };
  assert.equal(who.kind, 'agent');
  assert.equal(who.onBehalfOf.id, 'local-user');
  assert.equal((ask['prompt'] as { action: string }).action, 'reset');
  assert.equal(await page!.answer(ask["id"], false), 204);
  const no = await refused;
  assert.equal(no.isError, true);
  assert.match(text(no), /action\.forbidden/);
  assert.equal(countText(page!.tree()), 'Count 1');

  const allowed = client.callTool({ name: 'reset', arguments: {} });
  const ask2 = await page!.nextRequest('confirm');
  assert.equal(await page!.answer(ask2['id'], true), 204);
  const yes = await allowed;
  assert.notEqual(yes.isError, true, text(yes));
  await page!.treeWhere((tree) => countText(tree) === 'Count 0');
});

test('with no page connected a confirmation is refused at once', async (t) => {
  const { running, lines } = await started(t, {}, false);
  // No page: the optional permissions were declined when the review timed out, and the app opened.
  assert.deepEqual(await running.ready, { ok: true });
  const client = await connect(t, running);
  const startedAt = Date.now();
  const r = await client.callTool({ name: 'reset', arguments: {} });
  assert.equal(r.isError, true);
  assert.ok(Date.now() - startedAt < 2000, 'refused without waiting');
  assert.ok(lines.some((l) => l.includes('no page is open')));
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
  assert.deepEqual((await client.listTools()).tools.map((x) => x.name), ['bump']);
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
  for (let i = 0; i < 2; i++) {
    const running = await runApp({ definition: path, data, agent: true, timeouts: { approvalMs: 100 } });
    await running.ready;
    await running.close();
  }
  const running = await runApp({ definition: path, data, agent: { tools: ['bump'] }, timeouts: { approvalMs: 100 } });
  await running.ready;
  await running.close();
  const source = await loadSource({ definition: path, data });
  const store = await openAppData(source.dataDir, source.linked.definition.id);
  try {
    const agentGrants = store.grants.list({ kind: 'access', holder: 'local-agent' });
    assert.equal(agentGrants.length, 2, 'one grant reused across the first two runs, replaced when the lists changed');
    const valid = store.grants.list({ kind: 'access', holder: 'local-agent', valid: true });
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
