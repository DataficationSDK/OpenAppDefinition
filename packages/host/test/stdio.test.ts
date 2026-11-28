import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { HostError, approveInTerminal, serveAgentStdio } from '../src/index.ts';
import { counterDefinition, logger, tempDir, writeApp } from './helpers.ts';

/** The client side of a pair of in-memory streams. Every line written by the server is kept. */
class StreamClientTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  readonly lines: string[] = [];
  private readonly buffer = new ReadBuffer();
  private readonly toServer: PassThrough;
  private readonly fromServer: PassThrough;

  constructor(toServer: PassThrough, fromServer: PassThrough) {
    this.toServer = toServer;
    this.fromServer = fromServer;
  }

  async start(): Promise<void> {
    let pending = '';
    this.fromServer.on('data', (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      let i: number;
      while ((i = pending.indexOf('\n')) >= 0) {
        this.lines.push(pending.slice(0, i));
        pending = pending.slice(i + 1);
      }
      this.buffer.append(chunk);
      for (;;) {
        const message = this.buffer.readMessage();
        if (message === null) break;
        this.onmessage?.(message);
      }
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.toServer.write(serializeMessage(message));
  }

  async close(): Promise<void> {
    this.toServer.end();
    this.onclose?.();
  }
}

function requiredNotify(): Record<string, unknown> {
  const def = counterDefinition();
  (def['grants'] as Record<string, Record<string, unknown>>)['tellMe']!['required'] = true;
  (def['capabilities'] as Record<string, Record<string, unknown>>)['notify']!['required'] = true;
  return def;
}

async function serve(t: Parameters<typeof tempDir>[0], options: Partial<Parameters<typeof serveAgentStdio>[0]> & { definition: string; data: string }) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const { lines, log } = logger();
  const served = await serveAgentStdio({ ...options, stdin, stdout, log });
  t.after(() => served.close());
  const transport = new StreamClientTransport(stdin, stdout);
  const client = new Client({ name: 'stdio-agent', version: '1.0.0' });
  await client.connect(transport);
  return { served, client, transport, lines };
}

test('an agent is served over standard input and output with grants approved earlier', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, requiredNotify());
  const data = join(dir, 'data');
  const approved = await approveInTerminal({ definition, data, approveAll: true, output: new PassThrough() });
  assert.equal(approved.ok, true);
  const { client, transport, lines, served } = await serve(t, { definition, data });
  assert.deepEqual((await client.listTools()).tools.map((x) => x.name).sort(), ['bump', 'host_changes', 'reset']);
  const r = await client.callTool({ name: 'bump', arguments: {} });
  assert.notEqual(r.isError, true);
  const resource = await client.readResource({ uri: (await client.listResources()).resources.find((x) => x.name === 'count')!.uri });
  assert.equal((resource.contents[0] as { text: string }).text, '1');
  // With no person present, a call that needs confirmation is refused.
  const reset = await client.callTool({ name: 'reset', arguments: {} });
  assert.equal(reset.isError, true);
  for (const line of transport.lines) {
    const m = JSON.parse(line) as { jsonrpc?: string };
    assert.equal(m.jsonrpc, '2.0', 'only protocol messages reach the output stream');
  }
  assert.ok(lines.some((l) => l.includes('serving an agent')));
  await client.close();
  await served.closed;
});

test('the start is refused when a required grant was never approved', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, requiredNotify());
  const stdout = new PassThrough();
  const written: Buffer[] = [];
  stdout.on('data', (c: Buffer) => written.push(c));
  const err = await serveAgentStdio({ definition, data: join(dir, 'data'), stdin: new PassThrough(), stdout }).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.approval');
  assert.match(err.message, /tellMe/);
  assert.match(err.message, /[Aa]pprove/);
  assert.equal(Buffer.concat(written).length, 0, 'nothing was written to the protocol stream');
});

test('optional grants never approved leave those capabilities unavailable', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, counterDefinition());
  const { client, lines } = await serve(t, { definition, data: join(dir, 'data') });
  assert.ok(lines.some((l) => l.includes('not approved earlier')));
  const r = await client.callTool({ name: 'bump', arguments: {} });
  assert.notEqual(r.isError, true);
});

test('approveAll approves as asked and warns that it is for testing', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, requiredNotify());
  const { client, lines } = await serve(t, { definition, data: join(dir, 'data'), approveAll: true });
  assert.ok(lines.some((l) => l.startsWith('warning:') && l.includes('testing')));
  const r = await client.callTool({ name: 'bump', arguments: {} });
  assert.notEqual(r.isError, true);
});

test('an app without an agent surface is refused', async (t) => {
  const dir = tempDir(t);
  const def = counterDefinition();
  delete (def['surfaces'] as Record<string, unknown>)['agent'];
  const definition = writeApp(dir, def);
  const err = await serveAgentStdio({ definition, data: join(dir, 'data'), stdin: new PassThrough(), stdout: new PassThrough() }).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.agent');
});

test('served alone, the report names the agent surface as served and the visual one as missing', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, counterDefinition());
  const { client } = await serve(t, { definition, data: join(dir, 'data'), approveAll: true });
  const uri = (await client.listResources()).resources.find((x) => x.name === 'report')!.uri;
  const report = JSON.parse(((await client.readResource({ uri })).contents[0] as { text: string }).text) as { items: { kind: string; name: string; status: string }[] };
  assert.deepEqual(Object.fromEntries(report.items.filter((i) => i.kind === 'surface').map((i) => [i.name, i.status])), { visual: 'missing', agent: 'satisfied' });
  await client.close();
});
