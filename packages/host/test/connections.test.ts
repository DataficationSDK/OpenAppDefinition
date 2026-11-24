import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { DEFAULT_LIMITS, runApp } from '../src/index.ts';
import type { RunningApp } from '../src/index.ts';
import { listen } from '../src/http.ts';
import { HeadlessPage, addressOf, byId, counterDefinition, countText, eventually, openAllowing, raw, streamStatus, tempDir, writeApp } from './helpers.ts';

/** Sends `text` on a new connection and resolves with everything received once the server closes it. */
function untilClosed(port: number, text: string, what: string, limitMs = 10_000): Promise<string> {
  return new Promise((resolveText, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect({ host: '127.0.0.1', port }, () => socket.write(text));
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`the server did not close the connection of ${what} within ${limitMs} ms`));
    }, limitMs);
    socket.on('data', (c: Buffer) => chunks.push(c));
    socket.on('close', () => {
      clearTimeout(timer);
      resolveText(Buffer.concat(chunks).toString('utf8'));
    });
    socket.on('error', () => {});
  });
}

/** Opens a connection that sends a request's head and part of its body, and keeps it open. */
function holding(port: number, head: string, sockets: Socket[]): Socket {
  const s = connect({ host: '127.0.0.1', port }, () => s.write(head));
  s.on('error', () => {});
  sockets.push(s);
  return s;
}

/** The status line's code of a raw response, or 0 when there is none. */
function statusOf(response: string): number {
  const m = /^HTTP\/1\.1 (\d{3}) /.exec(response);
  return m === null ? 0 : Number(m[1]);
}

function tokenOf(url: string): string {
  return new URL(url).pathname.split('/')[1]!;
}

const keepAlive = (port: number, method: string, path: string, extra = ''): string => `${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n${extra}\r\n`;

test('the defaults leave room for the owner: what everyone else can hold plus one address of the owner fits in the connections', () => {
  const others = DEFAULT_LIMITS.streams + DEFAULT_LIMITS.requests + DEFAULT_LIMITS.agentRequests;
  const owner = DEFAULT_LIMITS.streamsPerAddress + DEFAULT_LIMITS.requestsPerAddress;
  assert.deepEqual([DEFAULT_LIMITS.streams, DEFAULT_LIMITS.requests, DEFAULT_LIMITS.agentRequests, DEFAULT_LIMITS.streamsPerAddress, DEFAULT_LIMITS.requestsPerAddress, DEFAULT_LIMITS.connections], [16, 24, 8, 4, 8, 64]);
  assert.equal(others, 48);
  assert.equal(owner, 12);
  assert.ok(others + owner <= DEFAULT_LIMITS.connections, '16 + 24 + 8 + 4 + 8 = 60, at most 64');
});

test('limits that leave the owner no room are refused at start, naming the limits, before anything is opened', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const data = join(dir, 'data');
  for (const limits of [{ connections: 59 }, { agentRequests: 13 }, { streams: 10, connections: 25 }]) {
    await assert.rejects(runApp({ definition: path, data, limits }), (e: Error & { code?: string }) => {
      assert.equal(e.code, 'host.options');
      for (const name of ['limits.connections', 'limits.streams', 'limits.requests', 'limits.agentRequests', 'limits.streamsPerAddress', 'limits.requestsPerAddress']) assert.ok(e.message.includes(name), `${name} in: ${e.message}`);
      return true;
    });
  }
  assert.equal(existsSync(data), false, 'nothing was created');
  // Exactly enough is accepted.
  const running = await runApp({ definition: path, data, limits: { connections: 60 } });
  await running.close();
});

test('the server closes every connection after its answer and handles one request per connection', async (t) => {
  const { server } = await listen((_req, res) => {
    res.writeHead(200, { 'Content-Length': '2' });
    res.end('ok');
  }, { port: 0, maxConnections: 8 });
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  assert.equal(server.headersTimeout, 5_000, 'five seconds to send the head by default');
  assert.equal(server.requestTimeout, 60_000);
  assert.equal(server.maxRequestsPerSocket, 1);
  const port = (server.address() as { port: number }).port;
  const one = keepAlive(port, 'GET', '/');
  const answered = await untilClosed(port, one, 'a request asking to keep the connection');
  assert.equal(statusOf(answered), 200);
  assert.match(answered, /\r\nConnection: close\r\n/i);
  // A request sent after the first on the same connection is never handled.
  const pipelined = await untilClosed(port, one + one + one, 'three requests on one connection');
  assert.equal(pipelined.split('HTTP/1.1 200 ').length - 1, 1, 'one request handled');
});

test('a connection that sends no request head is closed within the time it is given', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), timeouts: { headersMs: 300, headersCheckMs: 50 } });
  t.after(() => running.close());
  const port = Number(new URL(running.url).port);
  const started = Date.now();
  const nothing = await untilClosed(port, '', 'a connection that sends nothing');
  assert.equal(nothing, '', 'nothing is answered');
  assert.ok(Date.now() - started >= 250, 'not before its time');
  // A head that never ends is closed the same way.
  assert.equal(statusOf(await untilClosed(port, `GET /${tokenOf(running.url)}/ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`, 'a head that never ends')), 0);
  await assert.rejects(runApp({ definition: writeApp(dir, counterDefinition(), 'other'), data: join(dir, 'other'), timeouts: { headersMs: 60_001 } }), /timeouts\.headersMs/);
});

test('every response closes its connection: at every address, at the agent endpoint and at a path that names nothing', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }], agent: { for: 'ben' } });
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  const port = owner.port;
  const ben = tokenOf(addressOf(running, 'ben'));
  const auth = `Authorization: Bearer ${running.agent!.token}\r\n`;
  const initialize = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'raw', version: '1.0.0' } } });
  const cases: [string, string][] = [
    ["the owner's page", keepAlive(port, 'GET', `/${tokenOf(running.url)}/`)],
    ["a member's script", keepAlive(port, 'GET', `/${ben}/app.css`)],
    ["a member's answer", keepAlive(port, 'POST', `/${ben}/answer`, 'Content-Type: application/json\r\nContent-Length: 2\r\n') + '{}'],
    ['the agent endpoint', keepAlive(port, 'POST', '/mcp', `${auth}Content-Type: application/json\r\nContent-Length: 2\r\n`) + '{}'],
    // The agent's transport asks to keep its connection alive; it is closed all the same.
    ['a session the agent starts', keepAlive(port, 'POST', '/mcp', `${auth}Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${Buffer.byteLength(initialize)}\r\n`) + initialize],
    ['the agent endpoint without its token', keepAlive(port, 'GET', '/mcp')],
    ['a path that names nothing', keepAlive(port, 'GET', '/nothing/here')],
  ];
  for (const [what, text] of cases) {
    const answer = await untilClosed(port, text, what);
    assert.ok(statusOf(answer) > 0, `${what} is answered`);
    assert.match(answer, /\r\nConnection: close\r\n/i, `${what} says the connection closes`);
    assert.doesNotMatch(answer, /\r\nConnection: keep-alive\r\n/i, what);
  }
});

test('a member and their agent hold everything they can by every route, and the owner still opens the app and answers it', async (t) => {
  const dir = tempDir(t);
  const limits = { streams: 2, requests: 3, agentRequests: 2, streamsPerAddress: 2, requestsPerAddress: 3, connections: 12 };
  const running: RunningApp = await runApp({
    definition: writeApp(dir, counterDefinition()),
    data: join(dir, 'data'),
    people: [{ id: 'ana', name: 'Ana' }, { id: 'mem', name: 'Mem', devices: ['laptop', 'phone'] }],
    agent: { for: 'mem' },
    limits,
  });
  t.after(() => running.close());
  const port = Number(new URL(running.url).port);
  const laptop = tokenOf(addressOf(running, 'mem', 'laptop'));
  const phone = tokenOf(addressOf(running, 'mem', 'phone'));
  const sockets: Socket[] = [];
  const pages: HeadlessPage[] = [];
  t.after(() => {
    for (const s of sockets) s.destroy();
    for (const p of pages) p.close();
  });

  // Asking to keep connections open after quick requests holds nothing: each is closed once answered.
  const quick = await Promise.all(Array.from({ length: 24 }, (_, i) => untilClosed(port, keepAlive(port, 'GET', `/${i % 2 === 0 ? laptop : phone}/app.css`), `quick request ${i}`)));
  for (const answer of quick) if (statusOf(answer) !== 0) assert.match(answer, /\r\nConnection: close\r\n/i);
  // Pages: as many as the members may hold together, then refused.
  pages.push(await HeadlessPage.open(addressOf(running, 'mem', 'laptop')), await HeadlessPage.open(addressOf(running, 'mem', 'phone')));
  assert.equal(await streamStatus(addressOf(running, 'mem', 'phone')), 503);
  // Requests whose bodies never arrive: as many as the members may hold together, then refused.
  const hold = (token: string): Socket => holding(port, `POST /${token}/info HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{`, sockets);
  hold(laptop);
  hold(laptop);
  hold(phone);
  await eventually(() => raw(port, { path: `/${phone}/` }).then((r) => r.status), (s) => s === 503, 'the members to hold every request they may');

  // The owner's page and event stream open, and the owner's answer to the sheet is accepted.
  const owner = await openAllowing(running.url);
  pages.push(owner);
  assert.deepEqual(await running.ready, { ok: true });

  // Now the agent can be served: it holds as many requests as its endpoint may, and one more is refused before its body arrives.
  const auth = `Authorization: Bearer ${running.agent!.token}\r\n`;
  const agentHead = `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${auth}Content-Type: application/json\r\nContent-Length: 1000\r\n\r\n{`;
  holding(port, agentHead, sockets);
  holding(port, agentHead, sockets);
  const probe = (): Promise<number> => raw(port, { method: 'POST', path: '/mcp', headers: { authorization: `Bearer ${running.agent!.token}`, 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status);
  await eventually(probe, (s) => s === 503, "the agent's endpoint to be full");
  assert.equal(statusOf(await untilClosed(port, `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${auth}Content-Type: application/json\r\nContent-Length: 1000\r\n\r\n`, 'an agent request with no body')), 503);

  // With all of that held, the owner opens another page and acts on it.
  owner.close();
  const again = await HeadlessPage.open(running.url);
  pages.push(again);
  await again.ready();
  await again.session!.event(byId(again.tree(), 'bump').key, 'press', {});
  await again.treeWhere((tree) => countText(tree) === 'Count 1');
  assert.equal((await again.info('people')).status, 200);
});

test('a request at the agent endpoint holds one of its places until its response has ended, and one more is refused before its body is read', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), agent: true });
  t.after(() => running.close());
  const page = await openAllowing(running.url);
  t.after(() => page.close());
  const port = page.port;
  const auth = `Authorization: Bearer ${running.agent!.token}\r\n`;
  const head = `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${auth}Content-Type: application/json\r\nContent-Length: 1000\r\n\r\n`;
  const sockets: Socket[] = [];
  t.after(() => sockets.forEach((s) => s.destroy()));
  for (let i = 0; i < DEFAULT_LIMITS.agentRequests; i++) holding(port, `${head}{`, sockets);
  // A complete request is answered at once when admitted (it is not an initialize), and refused while every place is held.
  const probe = (): Promise<number> => raw(port, { method: 'POST', path: '/mcp', headers: { authorization: `Bearer ${running.agent!.token}`, 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status);
  await eventually(probe, (s) => s === 503, 'eight agent requests to be held');
  // The ninth is refused with its body never sent.
  const ninth = await untilClosed(port, head, 'the ninth agent request');
  assert.equal(statusOf(ninth), 503);
  assert.match(ninth, /Too many agent requests/);
  // The places are the endpoint's own: the people's addresses still answer.
  assert.equal((await page.info('people')).status, 200);
  // When the eighth ends, its place is free again.
  sockets.pop()!.destroy();
  assert.equal(await eventually(probe, (s) => s !== 503, 'the place to be free again'), 400);
});
