import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createAgentServer } from '../src/index.ts';
import { serveStdio } from '../src/node.ts';
import { agentFor, alice, delegate, loadOk, makeHost, savings } from './helpers.ts';

function lines(stream: PassThrough): { next(): Promise<unknown> } {
  let buffer = '';
  const queue: unknown[] = [];
  const waiters: ((v: unknown) => void)[] = [];
  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, i)) as unknown;
      buffer = buffer.slice(i + 1);
      const w = waiters.shift();
      if (w !== undefined) w(msg);
      else queue.push(msg);
    }
  });
  return { next: () => (queue.length > 0 ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r))) };
}

test('serves an agent over standard input and output with a bounded read buffer', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings());
  const agent = agentFor(alice);
  delegate(host, app, agent, { actions: ['total'], resources: [] });
  const server = createAgentServer({ host, app, principal: agent });
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const out = lines(stdout);
  let closed = false;
  server.server.onclose = () => {
    closed = true;
  };
  await serveStdio(server, { stdin, stdout, maxMessageBytes: 4096 });
  const send = (m: unknown): void => {
    stdin.write(`${JSON.stringify(m)}\n`);
  };
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  const init = (await out.next()) as { result: { serverInfo: { name: string } } };
  assert.equal(init.result.serverInfo.name, 'com.example.savings');
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'total', arguments: {} } });
  const call = (await out.next()) as { id: number; result: { content: { text: string }[] } };
  assert.equal(call.id, 2);
  assert.equal(call.result.content[0]!.text, '0');
  // A line larger than the bound closes the connection rather than growing the buffer.
  stdin.write('x'.repeat(10_000));
  await new Promise((r) => setImmediate(r));
  assert.equal(closed, true);
  await server.close();
  await assert.rejects(serveStdio(server, { maxMessageBytes: 0 }), TypeError);
});
