import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalOrigin, httpProvider } from '../src/index.ts';
import type { FetchLike, HttpOptions } from '../src/index.ts';
import { ManualClock } from '@openappdefinition/runtime';
import { aborted, agentFor, alice, appA, bob, carol, ctx, refuses, ticks } from './helpers.ts';
import type { ProviderInstance } from '@openappdefinition/runtime';

const ORIGIN = 'https://api.example.com';
const SECRET = 'Bearer s3cr3t-token-0123456789';
const TOKEN = 's3cr3t-token-0123456789';

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: unknown;
  credentials: unknown;
}

/** A fetch that records exactly what would have been sent and answers with `answer`. */
function recorder(answer: (sent: Sent, init: RequestInit) => Response | Promise<Response> = () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } })): { fetch: FetchLike; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch: FetchLike = async (url, init) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const s: Sent = { url, method: String(init.method), headers, body: init.body, redirect: init.redirect, credentials: init.credentials };
    sent.push(s);
    return answer(s, init);
  };
  return { fetch, sent };
}

async function connected(options: HttpOptions, config: Record<string, unknown> = { origin: ORIGIN }): Promise<ProviderInstance> {
  return httpProvider(options).connect(config, { app: appA, alias: 'api' });
}

function assertAllOnOrigin(sent: Sent[]): void {
  for (const s of sent) assert.equal(new URL(s.url).origin, ORIGIN, `request left the origin: ${s.url}`);
}

test('http: get builds the URL from the origin, path and query, and never follows redirects', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  const out = (await api.call('get', { path: '/v1/tickets', query: { status: 'open', q: 'a&b=c#d' } }, ctx())) as Record<string, unknown>;
  assert.deepEqual(out, { status: 200, headers: { 'content-type': 'application/json' }, body: { ok: true } });
  assert.equal(r.sent.length, 1);
  const u = new URL(r.sent[0]!.url);
  assert.equal(u.origin, ORIGIN);
  assert.equal(u.pathname, '/v1/tickets');
  assert.equal(u.searchParams.get('q'), 'a&b=c#d');
  assert.equal(u.hash, '');
  assert.equal(r.sent[0]!.method, 'GET');
  assert.equal(r.sent[0]!.redirect, 'manual');
  assert.equal(r.sent[0]!.credentials, 'omit');
});

const HOSTILE_PATHS: unknown[] = [
  'https://evil.example.net/x',
  'http://evil.example.net/x',
  'http:/evil.example.net',
  'javascript:alert(1)',
  '//evil.example.net/x',
  '///evil.example.net/x',
  '/\\evil.example.net/x',
  '\\\\evil.example.net\\x',
  '\\/evil.example.net',
  'evil.example.net/x',
  ' /x',
  '',
  'x',
  '/..',
  '/../admin',
  '/v1/tickets/../../admin',
  '/v1/./tickets',
  '/v1/tickets/..',
  '/v1/%2e%2e/admin',
  '/v1/%2E%2E/admin',
  '/v1/.%2e/admin',
  '/v1/..;/admin',
  '/v1/.;x/admin',
  '/v1%2fadmin',
  '/v1%2Fadmin',
  '/v1%5cadmin',
  '/v1/%252e%252e/admin',
  '/public/%c0%ae%c0%ae/private',
  '/public/%C0%AE./private',
  '/%e0%80%ae/',
  '/%c0%af',
  '/%e0%80%af',
  '/%ff',
  '/%fe%ff',
  '/%80',
  '/a%bf',
  '/%c3',
  '/%c3%28',
  '/%ed%a0%80',
  '/%ed%bf%bf',
  '/%f4%90%80%80',
  '/%f8%88%80%80%80',
  '/%ef%bc%8e%ef%bc%8e/admin',
  '/v1/%ef%bc%8e/admin',
  '/a%ef%bc%8fb',
  '/a%ef%bc%bcb',
  '/a%c2%85b',
  '/a%c2%9fb',
  '/v1%252fadmin',
  '/v1%00admin',
  '/v1%0d%0aHost:%20evil',
  '/v1%7f',
  '/v1%zz',
  '/v1%',
  '/v1%2',
  '/a\\b',
  '/a\u0000b',
  '/a\tb',
  '/a\nb',
  '/a\r\nHost: evil.example.net',
  '/a b',
  '/a#frag',
  '/a?x=1',
  '/café',
  '/　x',
  '/．．/admin',
  '/a"b',
  '/a<b>',
  '/a{b}',
  '/a|b',
  '/a^b',
  '/a`b',
  '/a[b]',
  `/${'a'.repeat(3000)}`,
  42,
  null,
  ['/x'],
  { toString: () => '/x' },
];

test('http: hostile paths are refused and nothing is sent', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  for (const path of HOSTILE_PATHS) {
    await refuses(api.call('get', { path }, ctx()), /path|plain data|text/);
    await refuses(api.call('send', { method: 'POST', path, body: {} }, ctx()), /path|plain data|text/);
  }
  assert.equal(r.sent.length, 0);
});

test('http: unusual but origin-relative paths stay on the origin', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  for (const path of ['/caf%C3%A9', '/%41', '/%e2%82%ac', '/', '/@evil.example.net', '/user:pass@evil.example.net/x', "/a;b=c/d!$&'()*+,=:@~-._", '/a%20b', '/x/...', '/x/.hidden', '/x/..x']) {
    await api.call('get', { path }, ctx());
  }
  assertAllOnOrigin(r.sent);
  assert.equal(new URL(r.sent[0]!.url).pathname, '/caf%C3%A9');
  assert.equal(new URL(r.sent[1]!.url).pathname, '/%41');
  assert.equal(new URL(r.sent[4]!.url).pathname, '/@evil.example.net');
  assert.equal(new URL(r.sent[4]!.url).username, '');
});

test('http: configured origins must be public https origins', () => {
  const refused = [
    'http://api.example.com',
    'ftp://api.example.com',
    'https://localhost',
    'https://LOCALHOST',
    'https://localhost.',
    'https://a.localhost',
    'https://printer.local',
    'https://db.internal',
    'https://router.home.arpa',
    'https://intranet',
    'https://127.0.0.1',
    'https://127.1',
    'https://0x7f.1',
    'https://0x7f000001',
    'https://2130706433',
    'https://0177.0.0.1',
    'https://0.0.0.0',
    'https://10.1.2.3',
    'https://172.16.0.1',
    'https://172.31.255.255',
    'https://192.168.0.10',
    'https://169.254.169.254',
    'https://100.64.0.1',
    'https://224.0.0.1',
    'https://255.255.255.255',
    'https://[::1]',
    'https://api.example.com/',
    'https://api.example.com/v1',
    'https://api.example.com?x',
    'https://user@api.example.com',
    'https://user:pw@api.example.com',
    'https://api.example.com:0',
    'https://api.example.com:99999',
    'https://-bad.example.com',
    'https://a..example.com',
    'https://.example.com',
    'https://999.999.999.999',
    ' https://api.example.com',
    'https://api.example.com\n',
    '',
    42,
  ];
  for (const origin of refused) assert.throws(() => canonicalOrigin(origin), Error, String(origin));
  assert.equal(canonicalOrigin('https://API.Example.com'), 'https://api.example.com');
  assert.equal(canonicalOrigin('https://api.example.com:443'), 'https://api.example.com');
  assert.equal(canonicalOrigin('https://api.example.com:8443'), 'https://api.example.com:8443');
  assert.equal(canonicalOrigin('https://8.8.8.8'), 'https://8.8.8.8');
  assert.equal(canonicalOrigin('https://localhost:8443', { allowPrivate: true }), 'https://localhost:8443');
  assert.equal(canonicalOrigin('https://10.0.0.1', { allowPrivate: true }), 'https://10.0.0.1');
  assert.equal(canonicalOrigin('http://api.example.com', { allowHttp: true }), 'http://api.example.com');
});

test('http: connect refuses private origins unless the host allows them', async () => {
  await refuses(async () => connected({ fetch: recorder().fetch }, { origin: 'https://127.0.0.1' }), /private/);
  await refuses(async () => connected({ fetch: recorder().fetch }, { origin: 'https://localhost' }), /private/);
  await refuses(async () => connected({ fetch: recorder().fetch }, { origin: ORIGIN, extra: 1 }), /does not take/);
  await refuses(async () => connected({ fetch: recorder().fetch }, {}), /origin/);
  const r = recorder();
  const api = await connected({ fetch: r.fetch, allowPrivate: true }, { origin: 'https://localhost:8443' });
  await api.call('get', { path: '/x' }, ctx());
  assert.equal(new URL(r.sent[0]!.url).origin, 'https://localhost:8443');
});

test('http: headers an app must not set are refused', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  const refused: Record<string, string>[] = [
    { host: 'evil.example.net' },
    { Host: 'evil.example.net' },
    { cookie: 'a=b' },
    { Cookie: 'a=b' },
    { 'proxy-authorization': 'x' },
    { 'Proxy-Anything': 'x' },
    { connection: 'close' },
    { 'keep-alive': 'x' },
    { 'transfer-encoding': 'chunked' },
    { te: 'trailers' },
    { upgrade: 'websocket' },
    { 'content-length': '5' },
    { 'x-forwarded-for': '1.2.3.4' },
    { 'X-Forwarded-Host': 'evil.example.net' },
    { forwarded: 'for=1.2.3.4' },
    { 'x-http-method-override': 'DELETE' },
    { 'X-Method-Override': 'DELETE' },
    { 'sec-fetch-site': 'same-origin' },
    { 'accept-encoding': 'gzip' },
    { 'bad name': 'x' },
    { 'x:y': 'x' },
    { '': 'x' },
    { 'x-a': 'a\r\nhost: evil.example.net' },
    { 'x-a': 'a\nb' },
    { 'x-a': 'café' },
    { 'x-a': 'a\u0000' },
    { 'X-A': '1', 'x-a': '2' },
  ];
  for (const headers of refused) await refuses(api.call('get', { path: '/', headers }, ctx()), /header/);
  // Every header the contract lists, and every name under its prefixes, is refused rather than dropped.
  const listed = [
    'host', 'cookie', 'cookie2', 'set-cookie', 'set-cookie2', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'content-length', 'expect',
    'origin', 'referer', 'via', 'forwarded', 'max-forwards', 'http2-settings', 'accept-encoding', 'accept-charset', 'date', 'dnt', 'access-control-request-headers',
    'access-control-request-method', 'x-real-ip', 'x-original-url', 'x-rewrite-url', 'proxy-x', 'sec-x', 'x-forwarded-x', 'x-http-method-override', 'x-http-method', 'x-method-override',
  ];
  for (const name of listed) await refuses(api.call('get', { path: '/', headers: { [name]: 'x' } }, ctx()), new RegExp(`header ${name} cannot be set`));
  await refuses(api.call('get', { path: '/', headers: { 'x-a': 5 } as unknown as Record<string, string> }, ctx()), /header/);
  assert.equal(r.sent.length, 0);
  await api.call('get', { path: '/', headers: { Accept: 'application/json', 'X-Custom': 'yes', authorization: 'Bearer app-own' } }, ctx());
  assert.equal(r.sent[0]!.headers['accept'], 'application/json');
  assert.equal(r.sent[0]!.headers['x-custom'], 'yes');
  // With no host auth configured, the app may send its own authorization.
  assert.equal(r.sent[0]!.headers['authorization'], 'Bearer app-own');
});

test('http: the host secret goes only to the origin and never reaches the app', async () => {
  const leakyAnswer = (s: Sent): Response =>
    new Response(JSON.stringify({ echoed: s.headers, nested: [{ token: TOKEN }], [`key-${TOKEN}`]: 1 }), {
      status: 401,
      headers: { 'content-type': 'application/json', 'x-echo': s.headers['authorization'] ?? '', 'www-authenticate': `Bearer error="${TOKEN}"`, 'set-cookie': 'session=1' },
    });
  const r = recorder(leakyAnswer);
  const provider = httpProvider({ fetch: r.fetch, secrets: { 'https://API.example.com:443': SECRET } });
  const api = await provider.connect({ origin: ORIGIN, auth: 'host' }, { app: appA, alias: 'api' });
  const out = await api.call('get', { path: '/v1/me' }, ctx());
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0]!.headers['authorization'], SECRET);
  assertAllOnOrigin(r.sent);
  const text = JSON.stringify(out);
  assert.ok(!text.includes(TOKEN), `secret in response: ${text}`);
  assert.ok(!text.includes('session=1'), 'set-cookie reached the app');
  assert.equal((out as { status: number }).status, 401);

  // An app cannot override or duplicate the host credential.
  await refuses(api.call('get', { path: '/', headers: { Authorization: 'Bearer mine' } }, ctx()), /set by the host/);

  // A text answer echoing the secret is scrubbed too.
  const r2 = recorder(() => new Response(`you sent ${SECRET}`, { headers: { 'content-type': 'text/plain' } }));
  const api2 = await httpProvider({ fetch: r2.fetch, secrets: { [ORIGIN]: SECRET } }).connect({ origin: ORIGIN, auth: 'host' }, { app: appA, alias: 'api' });
  const out2 = (await api2.call('get', { path: '/' }, ctx())) as { body: string };
  assert.ok(!out2.body.includes(TOKEN));

  // A network error whose text names the secret is not passed on.
  const failing: FetchLike = async () => {
    throw new Error(`connect failed with header ${SECRET}`);
  };
  const api3 = await httpProvider({ fetch: failing, secrets: { [ORIGIN]: SECRET } }).connect({ origin: ORIGIN, auth: 'host' }, { app: appA, alias: 'api' });
  const e = await refuses(api3.call('get', { path: '/' }, ctx()), /failed/);
  assert.ok(!e.message.includes(TOKEN));

  // A refused request carries no secret in its error.
  const e2 = await refuses(api.call('get', { path: '//evil.example.net' }, ctx()), /path/);
  assert.ok(!e2.message.includes(TOKEN));
});

test('http: auth host without connected credentials fails without naming any', async () => {
  const p = httpProvider({ fetch: recorder().fetch, secrets: { 'https://other.example.com': SECRET } });
  const e = await refuses(async () => p.connect({ origin: ORIGIN, auth: 'host' }, { app: appA, alias: 'api' }), /no credentials/);
  assert.ok(!e.message.includes(TOKEN));
  const bad = httpProvider({ fetch: recorder().fetch, secrets: { [ORIGIN]: `${SECRET}\r\nx-evil: 1` } });
  const e2 = await refuses(async () => bad.connect({ origin: ORIGIN, auth: 'host' }, { app: appA, alias: 'api' }), /not usable/);
  assert.ok(!e2.message.includes(TOKEN));
});

test('http: the credential lookup is told the instance and the capability, never who calls; every caller carries the same', async () => {
  const r = recorder();
  const seen: unknown[] = [];
  let connected = true;
  const p = httpProvider({
    fetch: r.fetch,
    secrets: (request) => {
      seen.push(request);
      return connected ? { header: 'X-Api-Key', value: 'k-owner-123456' } : undefined;
    },
  });
  const api = await p.connect({ origin: ORIGIN, auth: 'host' }, { app: appA, alias: 'api', part: ['kid'] });
  await api.call('get', { path: '/' }, ctx());
  await api.call('get', { path: '/' }, ctx(agentFor(bob)));
  await api.call('get', { path: '/' }, ctx(carol));
  assert.deepEqual(r.sent.map((x) => x.headers['x-api-key']), ['k-owner-123456', 'k-owner-123456', 'k-owner-123456']);
  assert.deepEqual(seen[0], { origin: ORIGIN, app: appA, alias: 'api', part: ['kid'] });
  assert.ok(seen.every((x) => Object.keys(x as object).sort().join() === 'alias,app,origin,part'), 'nothing about the caller');
  await refuses(api.call('get', { path: '/', headers: { 'x-api-key': 'mine' } }, ctx()), /set by the host/);
  connected = false;
  await refuses(api.call('get', { path: '/' }, ctx()), /no credentials/);
});

test('http: redirects are returned, never followed', async () => {
  const r = recorder(() => new Response(null, { status: 302, headers: { location: 'https://evil.example.net/steal' } }));
  const api = await connected({ fetch: r.fetch });
  const out = (await api.call('get', { path: '/go' }, ctx())) as { status: number; headers: Record<string, string>; body: unknown };
  assert.equal(out.status, 302);
  assert.equal(out.headers['location'], 'https://evil.example.net/steal');
  assert.equal(out.body, null);
  assert.equal(r.sent.length, 1);
  assertAllOnOrigin(r.sent);
  // A platform that hides the redirect (an opaque redirect in browsers) fails the call.
  const opaque: FetchLike = async () => ({ type: 'opaqueredirect', status: 0, headers: new Headers(), body: null }) as unknown as Response;
  const api2 = await connected({ fetch: opaque });
  await refuses(api2.call('get', { path: '/go' }, ctx()), /redirect/);
});

function streamOf(chunks: number, size: number, pulled: { n: number }): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled.n >= chunks) {
        controller.close();
        return;
      }
      pulled.n++;
      controller.enqueue(new Uint8Array(size).fill(97));
    },
  });
}

test('http: response bodies are capped while streaming', async () => {
  const pulled = { n: 0 };
  const r = recorder(() => new Response(streamOf(1000, 64 * 1024, pulled), { headers: { 'content-type': 'text/plain' } }));
  const api = await connected({ fetch: r.fetch });
  await refuses(api.call('get', { path: '/' }, ctx()), /larger than 1048576 bytes/);
  assert.ok(pulled.n <= 20, `read ${pulled.n} chunks past the cap`);

  const declared = recorder(() => new Response('small', { headers: { 'content-length': String(5 * 1024 * 1024) } }));
  await refuses((await connected({ fetch: declared.fetch })).call('get', { path: '/' }, ctx()), /larger than/);

  const exact = { n: 0 };
  const r3 = recorder(() => new Response(streamOf(16, 1024, exact), { headers: { 'content-type': 'text/plain' } }));
  const small = await connected({ fetch: r3.fetch, maxResponseBytes: 16 * 1024 });
  const out = (await small.call('get', { path: '/' }, ctx())) as { body: string };
  assert.equal(out.body.length, 16 * 1024);
  const r4 = recorder(() => new Response(streamOf(17, 1024, { n: 0 })));
  await refuses((await connected({ fetch: r4.fetch, maxResponseBytes: 16 * 1024 })).call('get', { path: '/' }, ctx()), /larger than 16384/);
});

test('http: bodies are decoded per the declared content type', async () => {
  const cases: [Response, unknown][] = [
    [new Response('{"a":[1,2]}', { headers: { 'content-type': 'application/json; charset=utf-8' } }), { a: [1, 2] }],
    [new Response('{"title":"x"}', { headers: { 'content-type': 'application/problem+json' } }), { title: 'x' }],
    [new Response('{"a":1}', { headers: { 'content-type': 'text/plain' } }), '{"a":1}'],
    [new Response('not json', { headers: { 'content-type': 'application/json' } }), 'not json'],
    [new Response('', { headers: { 'content-type': 'application/json' } }), null],
    [new Response(null, { status: 204 }), null],
    [new Response('café'), 'café'],
    // Binary content is decoded as UTF-8 text with invalid sequences replaced, so it cannot be read through http.
    [new Response(new Uint8Array([0xff, 0xfe, 0x41, 0xc3]), { headers: { 'content-type': 'application/octet-stream' } }), '\ufffd\ufffdA\ufffd'],
    [new Response(new Uint8Array([0x7b, 0xff, 0x7d]), { headers: { 'content-type': 'application/json' } }), '{\ufffd}'],
  ];
  for (const [response, body] of cases) {
    const api = await connected({ fetch: async () => response });
    const out = (await api.call('get', { path: '/' }, ctx())) as { body: unknown };
    assert.deepEqual(out.body, body);
  }
  const bad = await connected({ fetch: async () => ({ status: 700, headers: new Headers(), body: null }) as unknown as Response });
  await refuses(bad.call('get', { path: '/' }, ctx()), /invalid answer/);
});

test('http: send encodes json, form and text bodies', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  await api.call('send', { method: 'POST', path: '/items', body: { a: 1, b: 'x' }, encoding: 'json' }, ctx());
  await api.call('send', { method: 'PUT', path: '/items/1', body: { a: 1, b: ['x', 'y'], c: true }, encoding: 'form' }, ctx());
  await api.call('send', { method: 'PATCH', path: '/items/1', body: 'hello', encoding: 'text' }, ctx());
  await api.call('send', { method: 'DELETE', path: '/items/1' }, ctx());
  await api.call('send', { path: '/default' }, ctx());
  assert.deepEqual(
    r.sent.map((s) => [s.method, s.headers['content-type'] ?? null, s.body ?? null]),
    [
      ['POST', 'application/json', '{"a":1,"b":"x"}'],
      ['PUT', 'application/x-www-form-urlencoded', 'a=1&b=x&b=y&c=true'],
      ['PATCH', 'text/plain; charset=utf-8', 'hello'],
      ['DELETE', null, null],
      ['POST', null, null],
    ],
  );
  assertAllOnOrigin(r.sent);
  await refuses(api.call('send', { method: 'GET', path: '/' }, ctx()), /method/);
  await refuses(api.call('send', { method: 'TRACE', path: '/' }, ctx()), /method/);
  await refuses(api.call('send', { path: '/', body: { a: 1 }, encoding: 'text' }, ctx()), /text/);
  await refuses(api.call('send', { path: '/', body: { a: { b: 1 } }, encoding: 'form' }, ctx()), /form/);
  await refuses(api.call('send', { path: '/', body: 'x', encoding: 'xml' }, ctx()), /encoding/);
  await refuses(api.call('get', { path: '/', body: 'x' }, ctx()), /does not take/);
  await refuses(api.call('delete', { path: '/' }, ctx()), /no operation/);
  const tiny = await connected({ fetch: r.fetch, maxRequestBytes: 10 });
  await refuses(tiny.call('send', { path: '/', body: 'x'.repeat(11), encoding: 'text' }, ctx()), /larger than 10 bytes/);
  assert.equal(r.sent.length, 5);
});

test('http: cancellation stops before sending, while waiting and while reading', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  await refuses(api.call('get', { path: '/' }, ctx(alice, aborted())), /cancelled/);
  assert.equal(r.sent.length, 0);

  const hanging: FetchLike = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted by signal')));
    });
  const c1 = new AbortController();
  const p1 = (await connected({ fetch: hanging })).call('get', { path: '/' }, ctx(alice, c1.signal));
  c1.abort();
  await refuses(p1, /cancelled/);

  let cancelled = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(10));
      return new Promise((resolve) => setImmediate(resolve));
    },
    cancel() {
      cancelled = true;
    },
  });
  const c2 = new AbortController();
  const p2 = (await connected({ fetch: async () => new Response(endless) })).call('get', { path: '/' }, ctx(alice, c2.signal));
  await new Promise((resolve) => setImmediate(resolve));
  c2.abort();
  await refuses(p2, /cancelled/);
  assert.ok(cancelled, 'the body stream was not cancelled');
});

test('http: a disposed connection refuses calls', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  api.dispose?.();
  await refuses(api.call('get', { path: '/' }, ctx()), /disconnected/);
  assert.equal(r.sent.length, 0);
});

test('http: query values are encoded and cannot change the origin or path', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  await api.call('get', { path: '/s', query: { 'a/../b': '//evil.example.net', '@': 'x y', '#': '?' } }, ctx());
  const u = new URL(r.sent[0]!.url);
  assert.equal(u.origin, ORIGIN);
  assert.equal(u.pathname, '/s');
  assert.equal(u.searchParams.get('a/../b'), '//evil.example.net');
  await refuses(api.call('get', { path: '/', query: { a: 1 } as unknown as Record<string, string> }, ctx()), /query/);
  await refuses(api.call('get', { path: '/', query: 'a=1' as unknown as Record<string, string> }, ctx()), /query/);
  const many: Record<string, string> = {};
  for (let i = 0; i < 101; i++) many[`k${i}`] = 'v';
  await refuses(api.call('get', { path: '/', query: many }, ctx()), /more than 100/);
});

test('http: a send with a once key is made once and a repeat gets the first response; a get is always made', async () => {
  let n = 0;
  const r = recorder(() => new Response(JSON.stringify({ n: ++n }), { status: 201, headers: { 'content-type': 'application/json' } }));
  const api = await httpProvider({ fetch: r.fetch, clock: new ManualClock() }).connect({ origin: ORIGIN }, { app: appA, alias: 'api', part: [] });
  const first = await api.call('send', { path: '/v1/reports', body: { id: 7 } }, ctx(alice, undefined, 'report:7'));
  assert.deepEqual(await api.call('send', { path: '/v1/reports', body: { id: 7 } }, ctx(bob, undefined, 'report:7')), first);
  assert.equal(r.sent.length, 1);
  await refuses(api.call('send', { path: '/v1/reports', body: { id: 8 } }, ctx(alice, undefined, 'report:7')), /different input/);
  assert.equal(r.sent.length, 1);
  await api.call('get', { path: '/v1/reports' }, ctx(alice, undefined, 'k'));
  await api.call('get', { path: '/v1/reports' }, ctx(alice, undefined, 'k'));
  assert.equal(r.sent.length, 3);
  // A failed send is not remembered.
  let down = true;
  const flaky = await httpProvider({
    fetch: async () => {
      if (down) throw new Error('connection reset');
      return new Response('ok');
    },
    clock: new ManualClock(),
  }).connect({ origin: ORIGIN }, { app: appA, alias: 'api' });
  await refuses(flaky.call('send', { path: '/x' }, ctx(alice, undefined, 'x')), /failed/);
  down = false;
  assert.equal(((await flaky.call('send', { path: '/x' }, ctx(alice, undefined, 'x'))) as { body: unknown }).body, 'ok');
});

test('http: a service that does not answer in full within the time limit fails the call', async () => {
  const clock = new ManualClock();
  let signal: AbortSignal | undefined;
  const hanging = await httpProvider({
    clock,
    timeoutMs: 5000,
    fetch: async (_url, init) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => {});
    },
  }).connect({ origin: ORIGIN }, { app: appA, alias: 'api' });
  const pending = hanging.call('get', { path: '/' }, ctx());
  await ticks(2);
  clock.advance(4999);
  await ticks(2);
  clock.advance(1);
  await refuses(pending, /did not answer within 5000 ms/);
  assert.equal(signal?.aborted, true, 'the request is cancelled');
  // A body that trickles in past the limit fails the same way.
  const slow = await httpProvider({
    clock,
    timeoutMs: 5000,
    fetch: async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"partial"')) }), { headers: { 'content-type': 'application/json' } }),
  }).connect({ origin: ORIGIN }, { app: appA, alias: 'api' });
  const reading = slow.call('get', { path: '/' }, ctx());
  await ticks(4);
  clock.advance(5000);
  await refuses(reading, /did not answer within 5000 ms/);
  assert.equal(clock.pending, 0, 'no timer is left behind');
  assert.throws(() => httpProvider({ timeoutMs: 0 }), TypeError);
});

test('http: a path with an encoded dot is refused, in either case, and nothing is sent', async () => {
  const r = recorder();
  const api = await connected({ fetch: r.fetch });
  for (const path of ['/%2e', '/%2E', '/a%2eb', '/a/%2e%2e/b', '/a/.%2E/b', '/a/%2e/b']) await refuses(api.call('get', { path }, ctx()), /encoded character|\. or \.\. segments/);
  assert.equal(r.sent.length, 0);
});

test('http: an answer the platform reached through a redirect, or from another address, is refused', async () => {
  const answers: (() => Response)[] = [
    () => {
      const res = new Response('secret from an internal host');
      Object.defineProperty(res, 'redirected', { value: true });
      return res;
    },
    () => {
      const res = new Response('from elsewhere');
      Object.defineProperty(res, 'url', { value: 'http://169.254.169.254/latest/meta-data' });
      return res;
    },
  ];
  for (const answer of answers) {
    const api = await connected({ fetch: async () => answer() });
    await refuses(api.call('get', { path: '/r' }, ctx()), /another address than the service/);
  }
  const same = await connected({
    fetch: async () => {
      const res = new Response('ok');
      Object.defineProperty(res, 'url', { value: `${ORIGIN}/r` });
      return res;
    },
  });
  assert.equal(((await same.call('get', { path: '/r' }, ctx())) as { body: unknown }).body, 'ok');
});

test('http: a deeply nested JSON body is returned as its text, and a send under a once key is made once whatever its answer', async () => {
  const deep = '['.repeat(100_000) + ']'.repeat(100_000);
  let posts = 0;
  const api = await connected({
    clock: new ManualClock(),
    fetch: async (_url, init) => {
      if (init.method === 'POST') posts++;
      return new Response(deep, { headers: { 'content-type': 'application/json' } });
    },
  });
  const got = (await api.call('get', { path: '/deep' }, ctx())) as { body: unknown };
  assert.equal(typeof got.body, 'string');
  const shallow = (await (await connected({ fetch: async () => new Response('[[[1]]]', { headers: { 'content-type': 'application/json' } }) })).call('get', { path: '/' }, ctx())) as { body: unknown };
  assert.deepEqual(shallow.body, [[[1]]]);
  // The answer is too large to keep, so a repeat is refused rather than sent again.
  await api.call('send', { path: '/pay', body: { amount: 5 } }, ctx(alice, undefined, 'pay-1'));
  await refuses(api.call('send', { path: '/pay', body: { amount: 5 } }, ctx(alice, undefined, 'pay-1')), /already made under the same once key/);
  assert.equal(posts, 1);
  // An effect whose answer failed after the service received it stays made.
  let calls = 0;
  const broken = await connected({
    clock: new ManualClock(),
    fetch: async () => {
      calls++;
      return new Response(new ReadableStream({ pull: (c) => c.error(new Error('reset')) }));
    },
  });
  await refuses(broken.call('send', { path: '/pay' }, ctx(alice, undefined, 'k')), /could not be read/);
  await refuses(broken.call('send', { path: '/pay' }, ctx(alice, undefined, 'k')), /already made/);
  assert.equal(calls, 1);
});

test('http: once records keep a digest of the input and a bounded answer, so many large sends retain little', async () => {
  const big = 'a'.repeat(200_000);
  const api = await connected({ clock: new ManualClock(), fetch: async () => new Response(big) });
  for (let k = 0; k < 20; k++) await api.call('send', { path: '/x', body: big, encoding: 'text' }, ctx(alice, undefined, `k${k}`));
  await refuses(api.call('send', { path: '/x', body: big, encoding: 'text' }, ctx(alice, undefined, 'k3')), /already made/);
  await refuses(api.call('send', { path: '/x', body: `${big}b`, encoding: 'text' }, ctx(alice, undefined, 'k3')), /different input/);
});
