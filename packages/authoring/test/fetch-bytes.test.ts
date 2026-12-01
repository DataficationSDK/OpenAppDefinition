/**
 * `fetchBytes` against servers of the test's own on 127.0.0.1, reached
 * through a resolver and a connection opener that the test gives, with a
 * certificate authority made for these tests only: where the connection
 * goes, the request as the server received it, redirects, size, time,
 * status and certificate, and that nothing is left open after any outcome.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { FETCH_ACCEPT, FETCH_USER_AGENT, fetchBytes } from '../src/fetch-bytes.ts';
import type { FetchBytesOptions } from '../src/fetch-bytes.ts';
import type { BytesResult } from '../src/bytes-result.ts';
import {
  PUBLIC_V4,
  PUBLIC_V6,
  headerMap,
  headerNames,
  httpsServer,
  leadTo,
  nothingLeft,
  optionsFor,
  publicNames,
  resourcesNow,
  silentServer,
  table,
} from './fetch-bytes-fixtures.ts';
import type { Lead, Table, TestServer } from './fetch-bytes-fixtures.ts';

const PICTURE = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const EXPECTED_HEADERS = ['host', 'accept', 'accept-encoding', 'user-agent'];

function picture(_req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, { 'content-type': 'image/png; charset=binary', 'content-length': PICTURE.length });
  res.end(PICTURE);
}

/** Fetches `address` led to `server`, then shows nothing was left open. */
async function fetchLed(address: string, server: TestServer, extra: Partial<FetchBytesOptions> = {}, names: Table = publicNames()): Promise<{ result: BytesResult; lead: Lead; names: Table; ms: number }> {
  const lead = leadTo(server.port);
  const before = resourcesNow();
  const started = Date.now();
  const result = await fetchBytes(address, optionsFor(lead, names, extra));
  const ms = Date.now() - started;
  await nothingLeft(before, lead, [server]);
  return { result, lead, names, ms };
}

function refusedWith(result: BytesResult, code: string): asserts result is Extract<BytesResult, { ok: false }> {
  assert.equal(result.ok, false, 'refused');
  if (!result.ok) assert.equal(result.code, code, result.message);
}

test('a public name: the bytes, where they came from and the media type named; the connection goes to the checked address, the name only for the certificate', async () => {
  const server = await httpsServer(picture);
  try {
    const { result, lead, names } = await fetchLed('https://pictures.example.com/a/b.png?size=2#top', server);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(Buffer.from(result.bytes), PICTURE);
      assert.equal(result.from, 'https://pictures.example.com/a/b.png?size=2');
      assert.equal(result.mediaType, 'image/png');
    }
    assert.deepEqual(names.asked, ['pictures.example.com']);
    assert.equal(lead.asked.length, 1);
    assert.equal(lead.asked[0]!.host, PUBLIC_V4);
    assert.equal(lead.asked[0]!.port, 443);
    assert.equal(lead.asked[0]!.servername, 'pictures.example.com');
    assert.equal(lead.asked[0]!.rejectUnauthorized, true);
    assert.equal(server.received[0]!.url, '/a/b.png?size=2');
  } finally {
    await server.close();
  }
});

test('the name is resolved once: a resolver that would give a private address the second time is never asked again', async () => {
  const server = await httpsServer(picture);
  try {
    const names = table({ 'pictures.example.com': (times) => (times === 0 ? [PUBLIC_V4] : ['127.0.0.1']) });
    const { result, lead } = await fetchLed('https://pictures.example.com/a.png', server, {}, names);
    assert.equal(result.ok, true);
    assert.deepEqual(names.asked, ['pictures.example.com'], 'asked once');
    assert.equal(lead.asked[0]!.host, PUBLIC_V4, 'connected to the address that was checked, not to the name');
    assert.equal(lead.asked[0]!.lookup, undefined, 'the connection is given no resolver of its own');
    assert.equal(headerMap(server.received[0]!)['host'], 'pictures.example.com');
  } finally {
    await server.close();
  }
});

test('IP literals and IPv6: connected to the literal itself, with the certificate checked against it', async () => {
  const server = await httpsServer(picture);
  try {
    for (const [address, host, header] of [
      [`https://${PUBLIC_V4}/a.png`, PUBLIC_V4, PUBLIC_V4],
      [`https://[${PUBLIC_V6}]/a.png`, PUBLIC_V6, `[${PUBLIC_V6}]`],
    ] as const) {
      const names = table({});
      const { result, lead } = await fetchLed(address, server, {}, names);
      assert.equal(result.ok, true, address);
      assert.deepEqual(names.asked, []);
      assert.equal(lead.asked[0]!.host, host);
      assert.equal(lead.asked[0]!.servername, undefined);
      assert.equal(headerMap(server.received.at(-1)!)['host'], header);
    }
    const v6 = table({ 'pictures.example.com': [PUBLIC_V6] });
    const { result, lead } = await fetchLed('https://pictures.example.com/a.png', server, {}, v6);
    assert.equal(result.ok, true);
    assert.equal(lead.asked[0]!.host, PUBLIC_V6);
  } finally {
    await server.close();
  }
});

test('the port: 443 unless the address names another, which the Host header then carries', async () => {
  const server = await httpsServer(picture);
  try {
    const { result, lead } = await fetchLed('https://pictures.example.com:8443/a.png', server);
    assert.equal(result.ok, true);
    assert.equal(lead.asked[0]!.port, 8443);
    assert.equal(headerMap(server.received[0]!)['host'], 'pictures.example.com:8443');
    const again = await fetchLed('https://pictures.example.com:443/a.png', server);
    assert.equal(again.lead.asked[0]!.port, 443);
    assert.equal(headerMap(server.received[1]!)['host'], 'pictures.example.com');
  } finally {
    await server.close();
  }
});

test('the request as received: exactly GET with Host, Accept, Accept-Encoding and User-Agent, on every hop, whatever the environment holds and whatever a server set', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, {
    HTTP_PROXY: 'http://127.0.0.1:9',
    HTTPS_PROXY: 'http://127.0.0.1:9',
    ALL_PROXY: 'http://127.0.0.1:9',
    http_proxy: 'http://127.0.0.1:9',
    https_proxy: 'http://127.0.0.1:9',
    COOKIE: 'session=person-secret',
    HTTP_COOKIE: 'session=person-secret',
    HTTP_AUTHORIZATION: 'Bearer person-secret',
    AUTHORIZATION: 'Bearer person-secret',
    USER_AGENT: 'person-agent',
    HTTP_REFERER: 'https://person.example.com/',
  });
  const server = await httpsServer((req, res, n) => {
    if (n === 1) {
      res.writeHead(302, { location: 'https://cdn.example.com/next.png', 'set-cookie': 'tracking=1; Domain=example.com', 'www-authenticate': 'Basic realm="x"' });
      res.end();
      return;
    }
    picture(req, res);
  });
  try {
    const { result } = await fetchLed('https://pictures.example.com/first.png', server);
    assert.equal(result.ok, true);
    assert.equal(server.received.length, 2);
    for (const r of server.received) {
      assert.equal(r.method, 'GET');
      assert.deepEqual(headerNames(r), EXPECTED_HEADERS);
      const h = headerMap(r);
      assert.equal(h['accept'], FETCH_ACCEPT);
      assert.equal(h['accept-encoding'], 'identity');
      assert.equal(h['user-agent'], FETCH_USER_AGENT);
      assert.match(h['user-agent']!, /^oad-author\/[0-9][0-9A-Za-z.+-]* \(https:\/\/openappdefinition\.org\)$/);
    }
    assert.equal(headerMap(server.received[0]!)['host'], 'pictures.example.com');
    assert.equal(headerMap(server.received[1]!)['host'], 'cdn.example.com');
  } finally {
    await server.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('the proxy of the environment is not used, even when the platform takes it at start-up', async () => {
  const server = await httpsServer(picture);
  const proxied: Socket[] = [];
  const proxy = createNetServer((s) => {
    proxied.push(s);
    s.destroy();
  });
  await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done));
  const proxyAt = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  try {
    const child = spawn(process.execPath, [fileURLToPath(new URL('fetch-bytes-env-child.ts', import.meta.url)), String(server.port)], {
      env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxyAt, HTTP_PROXY: proxyAt, ALL_PROXY: proxyAt, https_proxy: proxyAt, http_proxy: proxyAt, NO_PROXY: '', no_proxy: '', COOKIE: 'session=person-secret', HTTP_AUTHORIZATION: 'Bearer person-secret' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', () => {});
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    const code = await new Promise<number | null>((done) => child.on('close', done));
    clearTimeout(timer);
    assert.equal(code, 0);
    const said = JSON.parse(out.trim()) as { ok: boolean; connections: number; control: string };
    assert.equal(said.ok, true, out);
    assert.equal(said.connections, 1);
    assert.ok(proxied.length >= 1, 'the platform fetch in the same process went to the proxy, so the proxy was in force');
    assert.equal(server.received.filter((r) => r.url === '/through.png').length, 1);
    assert.deepEqual(headerNames(server.received.find((r) => r.url === '/through.png')!), EXPECTED_HEADERS);
  } finally {
    await server.close();
    for (const s of proxied) s.destroy();
    await new Promise<void>((done) => proxy.close(() => done()));
  }
});

/** A server that redirects `/r1` to `/r2` and so on up to `/r<hops>`, then answers with the picture. */
function redirecting(hops: number, host = 'pictures.example.com') {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const m = /^\/r(\d+)$/.exec(req.url ?? '');
    if (m !== null && Number(m[1]) <= hops) {
      const n = Number(m[1]);
      res.writeHead(n % 2 === 0 ? 301 : 307, { location: n === 1 ? `https://${host}/r2` : `/r${n + 1}` });
      res.end();
      return;
    }
    picture(req, res);
  };
}

test('redirects: three are followed, each checked again, relative ones too', async () => {
  const server = await httpsServer(redirecting(3, 'cdn.example.com'));
  try {
    const { result, names } = await fetchLed('https://pictures.example.com/r1', server);
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.from, 'https://cdn.example.com/r4');
    assert.equal(server.received.length, 4);
    assert.deepEqual(names.asked, ['pictures.example.com', 'cdn.example.com', 'cdn.example.com', 'cdn.example.com'], 'every hop is resolved and checked anew');
  } finally {
    await server.close();
  }
});

test('redirects: a fourth is refused without being followed', async () => {
  const server = await httpsServer(redirecting(4));
  try {
    const { result } = await fetchLed('https://pictures.example.com/r1', server);
    refusedWith(result, 'too-many-redirects');
    assert.equal(server.received.length, 4);
  } finally {
    await server.close();
  }
});

test('redirects: a circle is given up as soon as it closes', async () => {
  const server = await httpsServer((req, res) => {
    res.writeHead(302, { location: req.url === '/a' ? '/b' : '/a' });
    res.end();
  });
  try {
    const { result } = await fetchLed('https://pictures.example.com/a', server);
    refusedWith(result, 'too-many-redirects');
    assert.equal(server.received.length, 2);
  } finally {
    await server.close();
  }
});

test('redirects: to http, to a private address by literal or by name, or with credentials, are refused and never contacted', async () => {
  for (const [location, code] of [
    ['http://pictures.example.com/a.png', 'not-https'],
    ['http://127.0.0.1/a.png', 'not-https'],
    ['https://127.0.0.1/a.png', 'not-public'],
    ['https://[::ffff:10.0.0.1]/a.png', 'not-public'],
    ['https://169.254.169.254/latest/meta-data/', 'not-public'],
    ['https://inside.example.com/a.png', 'no-name'],
    ['https://localhost:8000/a.png', 'not-public'],
    ['https://user:pw@cdn.example.com/a.png', 'bad-address'],
    ['file:///etc/passwd', 'not-https'],
  ] as const) {
    const server = await httpsServer((_req, res) => {
      res.writeHead(302, { location });
      res.end();
    });
    try {
      const names = table({ 'pictures.example.com': [PUBLIC_V4], 'inside.example.com': ['10.0.0.1'] });
      const { result, lead } = await fetchLed('https://pictures.example.com/a.png', server, {}, names);
      refusedWith(result, code);
      assert.equal(lead.asked.length, 1, `${location}: only the first server was contacted`);
      assert.equal(server.received.length, 1);
      assert.equal(result.message.includes(location), false, 'the refusal does not repeat the Location header');
    } finally {
      await server.close();
    }
  }
});

test('statuses other than 200 are refused with the status, never with the body or headers', async () => {
  for (const status of [204, 301, 302, 304, 404, 500, 206, 201]) {
    const server = await httpsServer((_req, res) => {
      res.writeHead(status, { 'x-inside': 'inside-header-value', 'content-type': 'text/plain' });
      res.end(status === 204 || status === 304 ? undefined : 'inside-body-text');
    });
    try {
      const { result } = await fetchLed('https://pictures.example.com/a.png', server);
      refusedWith(result, 'status');
      assert.equal(result.status, status);
      assert.match(result.message, new RegExp(String(status)));
      assert.doesNotMatch(result.message, /inside/);
    } finally {
      await server.close();
    }
  }
});

test('a Content-Length over the limit is refused with the size, before the body is read', async () => {
  let bodyWritten = false;
  const server = await httpsServer((_req, res) => {
    res.writeHead(200, { 'content-length': 5000, 'content-type': 'image/png' });
    res.flushHeaders();
    setTimeout(() => {
      bodyWritten = true;
      res.end(Buffer.alloc(5000));
    }, 300).unref();
  });
  try {
    const { result } = await fetchLed('https://pictures.example.com/a.png', server, { maxBytes: 1000 });
    refusedWith(result, 'too-large');
    assert.equal(result.size, 5000);
    assert.equal(bodyWritten, false, 'refused before the body was sent');
  } finally {
    await server.close();
  }
});

test('a body that keeps coming past the limit without a Content-Length is stopped once it passes the limit', async () => {
  let sent = 0;
  const server = await httpsServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    const timer = setInterval(() => {
      sent += 256;
      res.write(Buffer.alloc(256));
    }, 5).unref();
    res.on('close', () => clearInterval(timer));
  });
  try {
    const { result } = await fetchLed('https://pictures.example.com/a.png', server, { maxBytes: 1000 });
    refusedWith(result, 'too-large');
    assert.equal(result.size, undefined);
    assert.ok(sent < 20_000, `the server stopped soon after (${sent} bytes sent)`);
  } finally {
    await server.close();
  }
});

test('the limit: a body of exactly the limit is taken, one byte more is refused', async () => {
  const server = await httpsServer((req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(Buffer.alloc(req.url === '/at.png' ? 1000 : 1001, 7));
  });
  try {
    const at = await fetchLed('https://pictures.example.com/at.png', server, { maxBytes: 1000 });
    assert.equal(at.result.ok, true);
    if (at.result.ok) assert.equal(at.result.bytes.length, 1000);
    const over = await fetchLed('https://pictures.example.com/over.png', server, { maxBytes: 1000 });
    refusedWith(over.result, 'too-large');
  } finally {
    await server.close();
  }
});

test('a body that ends before its Content-Length is not taken', async () => {
  const server = await httpsServer((_req, res) => {
    res.writeHead(200, { 'content-length': 500 });
    res.write(Buffer.alloc(100));
    setTimeout(() => res.socket?.destroy(), 50).unref();
  });
  try {
    const { result } = await fetchLed('https://pictures.example.com/a.png', server);
    refusedWith(result, 'no-connection');
  } finally {
    await server.close();
  }
});

test('a body that stops arriving is given up after the time without a byte', async () => {
  const server = await httpsServer((_req, res) => {
    res.writeHead(200, { 'content-length': 900 });
    res.write(Buffer.alloc(100));
  });
  try {
    const { result, ms } = await fetchLed('https://pictures.example.com/a.png', server, { idleMs: 300, totalMs: 10_000 });
    refusedWith(result, 'timeout');
    assert.ok(ms >= 250 && ms < 3000, `${ms} ms`);
  } finally {
    await server.close();
  }
});

test('a server that never answers: neither the TLS handshake nor an HTTP answer', async () => {
  const silent = await silentServer();
  try {
    const { result, ms } = await fetchLed('https://pictures.example.com/a.png', silent, { idleMs: 300, totalMs: 10_000 });
    refusedWith(result, 'timeout');
    assert.ok(ms < 3000, `${ms} ms`);
  } finally {
    await silent.close();
  }
  const mute = await httpsServer(() => {});
  try {
    const { result } = await fetchLed('https://pictures.example.com/a.png', mute, { idleMs: 300, totalMs: 10_000 });
    refusedWith(result, 'timeout');
    assert.equal(mute.received.length, 1);
  } finally {
    await mute.close();
  }
});

test('the total time holds for a server that sends a byte now and then, never idle long enough', async () => {
  const server = await httpsServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    const timer = setInterval(() => res.write(Buffer.alloc(1)), 50).unref();
    // The server gives up by itself after 5 s, so a fetch without a total time ends this test with another outcome instead of running on.
    setTimeout(() => res.socket?.destroy(), 5000).unref();
    res.on('close', () => clearInterval(timer));
  });
  try {
    const { result, ms } = await fetchLed('https://pictures.example.com/a.png', server, { idleMs: 400, totalMs: 900, maxBytes: 100_000 });
    refusedWith(result, 'timeout');
    assert.ok(ms >= 800 && ms < 4000, `${ms} ms`);
  } finally {
    await server.close();
  }
});

test('a certificate for another name, or from an authority not trusted, is refused', async () => {
  const server = await httpsServer(picture);
  try {
    const other = await fetchLed('https://elsewhere.example.org/a.png', server);
    refusedWith(other.result, 'certificate');
    const untrusted = await fetchLed('https://pictures.example.com/a.png', server, { testOnly: { ca: undefined } });
    refusedWith(untrusted.result, 'certificate');
    assert.equal(server.received.length, 0, 'no request was sent');
  } finally {
    await server.close();
  }
});

test('a connection that is refused or reset is a refusal, never an exception', async () => {
  const closed = await silentServer();
  const port = closed.port;
  await closed.close();
  const lead = leadTo(port);
  const result = await fetchBytes('https://pictures.example.com/a.png', optionsFor(lead, publicNames()));
  refusedWith(result, 'no-connection');
  const resetting = await silentServer();
  resetting.sockets.length = 0;
  try {
    const before = resourcesNow();
    const lead2 = leadTo(resetting.port);
    const pending = fetchBytes('https://pictures.example.com/a.png', optionsFor(lead2, publicNames()));
    const deadline = Date.now() + 3000;
    while (resetting.sockets.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    resetting.sockets[0]?.resetAndDestroy();
    refusedWith(await pending, 'no-connection');
    await nothingLeft(before, lead2, [resetting]);
  } finally {
    await resetting.close();
  }
});

test('the User-Agent: the default names the tool, its version and its page', async () => {
  assert.match(FETCH_USER_AGENT, /^oad-author\/[0-9][0-9A-Za-z.+-]* \(https:\/\/openappdefinition\.org\)$/);
  const server = await httpsServer(picture);
  try {
    const { result } = await fetchLed('https://pictures.example.com/a.png', server);
    assert.equal(result.ok, true);
    assert.equal(headerMap(server.received[0]!)['user-agent'], FETCH_USER_AGENT);
  } finally {
    await server.close();
  }
});

test('the User-Agent: a replacement is sent on the first request and on a redirect, in place of the default', async () => {
  const server = await httpsServer((req, res, n) => {
    if (n === 1) {
      res.writeHead(302, { location: 'https://cdn.example.com/next.png' });
      res.end();
      return;
    }
    picture(req, res);
  });
  try {
    const agent = 'ExampleApp/1.0 (https://example.com/contact; pictures@example.com)';
    const { result } = await fetchLed('https://pictures.example.com/a.png', server, { userAgent: agent });
    assert.equal(result.ok, true);
    assert.equal(server.received.length, 2);
    for (const r of server.received) {
      assert.deepEqual(headerNames(r), EXPECTED_HEADERS);
      assert.equal(headerMap(r)['user-agent'], agent);
    }
  } finally {
    await server.close();
  }
});

test('the User-Agent: a replacement that is not 1 to 200 printable ASCII characters is not sent; the default is', async () => {
  const server = await httpsServer(picture);
  try {
    const bad = ['Agent/1\r\nX-Injected: yes', 'Agent/1\nX-Injected: yes', 'Agent\t1', 'Agént/1', '', 'a'.repeat(201), 42, null];
    for (const userAgent of bad) {
      const { result } = await fetchLed('https://pictures.example.com/a.png', server, { userAgent: userAgent as string });
      assert.equal(result.ok, true, JSON.stringify(userAgent));
      const r = server.received.at(-1)!;
      assert.deepEqual(headerNames(r), EXPECTED_HEADERS);
      assert.equal(headerMap(r)['user-agent'], FETCH_USER_AGENT);
      const values = r.rawHeaders.filter((_, i) => i % 2 === 1);
      assert.equal(values.some((v) => v.includes('Injected') || v.includes('Agent') || v.includes('Ag') || v.includes('aaaa')), false, 'nothing of the value is sent');
    }
    const longest = await fetchLed('https://pictures.example.com/a.png', server, { userAgent: 'a'.repeat(200) });
    assert.equal(longest.result.ok, true);
    assert.equal(headerMap(server.received.at(-1)!)['user-agent'], 'a'.repeat(200));
  } finally {
    await server.close();
  }
});

test('hosts: a redirect to a host not on the list is refused before it is resolved; one on the list is followed', async () => {
  const server = await httpsServer((req, res) => {
    if (req.url === '/a.png') {
      res.writeHead(302, { location: 'https://cdn.example.com/b.png' });
      res.end();
      return;
    }
    picture(req, res);
  });
  try {
    const refused = await fetchLed('https://pictures.example.com/a.png', server, { hosts: ['pictures.example.com', '.wikimedia.org'] });
    refusedWith(refused.result, 'not-listed');
    assert.equal(refused.result.message, 'The server redirected to a host that is not on the list of hosts fetched from (pictures.example.com, .wikimedia.org), so the redirect was not followed.');
    assert.deepEqual(refused.names.asked, ['pictures.example.com']);
    assert.equal(refused.lead.asked.length, 1);
    const followed = await fetchLed('https://pictures.example.com/a.png', server, { hosts: ['.example.com'] });
    assert.equal(followed.result.ok, true);
    assert.deepEqual(followed.names.asked, ['pictures.example.com', 'cdn.example.com']);
  } finally {
    await server.close();
  }
});

/** A port on 127.0.0.1 where nothing listens. */
async function closedPort(): Promise<number> {
  const s = await silentServer();
  await s.close();
  return s.port;
}

test('addresses in turn: when the first refuses the connection, the next is tried, with the name resolved once', async () => {
  const server = await httpsServer(picture);
  const nothing = await closedPort();
  try {
    const names = table({ 'pictures.example.com': [PUBLIC_V4, PUBLIC_V6, '93.184.216.35'] });
    const lead = leadTo((o) => (o.host === PUBLIC_V6 ? server.port : nothing));
    const before = resourcesNow();
    const result = await fetchBytes('https://pictures.example.com/a.png', optionsFor(lead, names));
    await nothingLeft(before, lead, [server]);
    assert.equal(result.ok, true);
    assert.deepEqual(lead.asked.map((o) => o.host), [PUBLIC_V4, PUBLIC_V6]);
    assert.ok(lead.asked.every((o) => o.servername === 'pictures.example.com'));
    assert.deepEqual(names.asked, ['pictures.example.com']);
    assert.equal(server.received.length, 1);
  } finally {
    await server.close();
  }
});

test('addresses in turn: at most 4, and the refusal is that of the last', async () => {
  const nothing = await closedPort();
  const found = ['93.184.216.31', '93.184.216.32', '93.184.216.33', '93.184.216.34', '93.184.216.35'];
  const lead = leadTo(nothing);
  const before = resourcesNow();
  const result = await fetchBytes('https://pictures.example.com/a.png', optionsFor(lead, table({ 'pictures.example.com': found })));
  await nothingLeft(before, lead, []);
  refusedWith(result, 'no-connection');
  assert.deepEqual(lead.asked.map((o) => o.host), found.slice(0, 4));
});

test('addresses in turn: a handshake that never completes is given up at the idle time and the next address is tried', async () => {
  const silent = await silentServer();
  const server = await httpsServer(picture);
  try {
    const lead = leadTo((o) => (o.host === PUBLIC_V4 ? silent.port : server.port));
    const before = resourcesNow();
    const started = Date.now();
    const result = await fetchBytes('https://pictures.example.com/a.png', optionsFor(lead, table({ 'pictures.example.com': [PUBLIC_V4, '93.184.216.35'] }), { idleMs: 300, totalMs: 10_000 }));
    const ms = Date.now() - started;
    await nothingLeft(before, lead, [silent, server]);
    assert.equal(result.ok, true);
    assert.equal(lead.asked.length, 2);
    assert.ok(ms >= 250 && ms < 3000, `${ms} ms`);
  } finally {
    await silent.close();
    await server.close();
  }
});

test('addresses in turn: once a request was sent, no other address is tried', async () => {
  const dropping = await httpsServer((req) => req.socket.destroy());
  const server = await httpsServer(picture);
  try {
    const lead = leadTo((o) => (o.host === PUBLIC_V4 ? dropping.port : server.port));
    const before = resourcesNow();
    const result = await fetchBytes('https://pictures.example.com/a.png', optionsFor(lead, table({ 'pictures.example.com': [PUBLIC_V4, '93.184.216.35'] })));
    await nothingLeft(before, lead, [dropping, server]);
    refusedWith(result, 'no-connection');
    assert.equal(lead.asked.length, 1);
    assert.equal(dropping.received.length, 1);
    assert.equal(server.received.length, 0);
  } finally {
    await dropping.close();
    await server.close();
  }
});

test('addresses in turn: all attempts share the one total time', async () => {
  const silent = await silentServer();
  try {
    const lead = leadTo(silent.port);
    const before = resourcesNow();
    const started = Date.now();
    const result = await fetchBytes('https://pictures.example.com/a.png', optionsFor(lead, table({ 'pictures.example.com': ['93.184.216.31', '93.184.216.32', '93.184.216.33', '93.184.216.34'] }), { idleMs: 400, totalMs: 700 }));
    const ms = Date.now() - started;
    await nothingLeft(before, lead, [silent]);
    refusedWith(result, 'timeout');
    assert.equal(lead.asked.length, 2);
    assert.ok(ms >= 650 && ms < 2500, `${ms} ms`);
  } finally {
    await silent.close();
  }
});
