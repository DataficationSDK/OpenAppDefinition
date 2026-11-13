import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { join } from 'node:path';
import { runApp } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { HeadlessPage, byId, counterDefinition, countText, raw, shape, tempDir, writeApp } from './helpers.ts';
import type { RawResponse } from './helpers.ts';

async function started(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions> = {}): Promise<{ running: RunningApp; page: HeadlessPage; port: number; token: string }> {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const running = await runApp({ definition: path, data: join(dir, 'data'), ...options });
  t.after(() => running.close());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  const req = await page.nextRequest('approve');
  await page.answer(req['id'], {});
  await page.ready();
  const url = new URL(running.url);
  return { running, page, port: Number(url.port), token: url.pathname.split('/')[1]! };
}

function noCors(r: RawResponse): void {
  for (const name of Object.keys(r.headers)) assert.ok(!name.startsWith('access-control-'), `no CORS header (${name})`);
}

test('without the token, with a wrong token, a wrong Host or a foreign Origin, every path answers the same 404', async (t) => {
  const { port, token, page } = await started(t);
  const good = `/${token}/`;
  const wrong = `/${'A'.repeat(token.length)}/`;
  const reference = await raw(port, { path: '/' });
  assert.equal(reference.status, 404);
  const cases: { name: string; path: string; method?: string; headers?: Record<string, string>; body?: string }[] = [
    { name: 'root', path: '/' },
    { name: 'no token, script', path: '/app.js' },
    { name: 'no token, events', path: '/events' },
    { name: 'wrong token', path: wrong },
    { name: 'wrong token, script', path: `${wrong}app.js` },
    { name: 'shorter token', path: `/${token.slice(0, 10)}/` },
    { name: 'token without slash', path: `/${token}` },
    { name: 'token in a query', path: `/?token=${token}` },
    { name: 'wrong Host', path: good, headers: { host: `evil.example:${port}` } },
    { name: 'localhost as Host', path: good, headers: { host: `localhost:${port}` } },
    { name: 'Host without port', path: good, headers: { host: '127.0.0.1' } },
    { name: 'foreign Origin', path: good, headers: { origin: 'http://evil.example' } },
    { name: 'other port Origin', path: good, headers: { origin: `http://127.0.0.1:${port + 1}` } },
    { name: 'null Origin', path: good, headers: { origin: 'null' } },
    { name: 'cross-site fetch', path: good, headers: { 'sec-fetch-site': 'cross-site' } },
    { name: 'same-site fetch', path: good, headers: { 'sec-fetch-site': 'same-site' } },
    { name: 'foreign Origin POST', path: `${good}answer`, method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: '{}' },
    { name: 'token as a cookie', path: '/', headers: { cookie: `token=${token}` } },
    { name: 'token as a bearer', path: '/', headers: { authorization: `Bearer ${token}` } },
    { name: 'agent path without an agent', path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
  ];
  for (const c of cases) {
    const r = await raw(port, { path: c.path, ...(c.method === undefined ? {} : { method: c.method }), ...(c.headers === undefined ? {} : { headers: c.headers }), ...(c.body === undefined ? {} : { body: c.body }) });
    assert.deepEqual(shape(r), shape(reference), c.name);
    noCors(r);
  }
  assert.equal(countText(page.tree()), 'Count 0');
});

test('unknown paths and traversal attempts in every parameter answer the same 404', async (t) => {
  const { port, token, page } = await started(t);
  const reference = await raw(port, { path: '/' });
  const p = `/${token}`;
  const gets = [
    `${p}/nope`,
    `${p}/app.js/x`,
    `${p}/../${token}/`,
    `${p}/%2e%2e/${token}/`,
    `${p}/./`,
    `${p}//app.js`,
    `${p}/app.js?v=1`,
    `${p}/?x=../../etc/passwd`,
    `${p}/#frag`,
    `${p}/info/other`,
    `${p}/info/..%2fexplanation`,
    `${p}/info/explanation/extra`,
    `${p}/info/__proto__`,
    `${p}/files/..%2F..%2F..%2Fetc%2Fpasswd`,
    `${p}/files/%2e%2e`,
    `${p}/files/%ZZ`,
    `${p}/files/oad-file%3Anot-issued`,
    `${p}/files/${encodeURIComponent('/etc/passwd')}`,
    `${p}/files/`,
    `${p}/events/x`,
    `${p}/view/x`,
    `/%2e%2e/${token}/`,
    `/${token}%2f/`,
  ];
  for (const path of gets) {
    const r = await raw(port, { path });
    assert.deepEqual(shape(r), shape(reference), path);
  }
  const posts = [`${p}/view/not-a-connection`, `${p}/view/../answer`, `${p}/view/${page.connection}/x`, `${p}/answer/x`, `${p}/upload/../answer`, `${p}/`, `${p}/app.js`, `${p}/events`];
  for (const path of posts) {
    const r = await raw(port, { method: 'POST', path, headers: { 'content-type': 'application/json' }, body: '{"v":1,"type":"hello"}' });
    assert.deepEqual(shape(r), shape(reference), `POST ${path}`);
  }
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) {
    const r = await raw(port, { method, path: `${p}/` });
    if (method === 'HEAD') assert.equal(r.status, 404, method);
    else assert.deepEqual(shape(r), shape(reference), method);
  }
  assert.equal(countText(page.tree()), 'Count 0');
});

test('state-changing requests need a JSON content type and stay within their size caps', async (t) => {
  const { port, token, page } = await started(t, { limits: { bodyBytes: 2048, uploadBytes: 4096 } });
  const bump = byId(page.tree(), 'bump').key;
  const message = JSON.stringify({ v: 1, type: 'event', id: 900, key: bump, name: 'press', payload: {} });
  const path = `/${token}/view/${page.connection}`;
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/json-patch+json', 'text/json', 'application/json; charset=latin1', '']) {
    const r = await raw(port, { method: 'POST', path, headers: type === '' ? {} : { 'content-type': type }, body: message });
    assert.equal(r.status, 415, `content type ${type || '(none)'}`);
    noCors(r);
  }
  const big = await raw(port, { method: 'POST', path: `/${token}/answer`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'x', answer: 'y'.repeat(5000) }) });
  assert.equal(big.status, 413);
  const declared = await raw(port, { method: 'POST', path: `/${token}/answer`, headers: { 'content-type': 'application/json', 'content-length': '999999999' }, body: '' }).catch(() => ({ status: 413 }) as RawResponse);
  assert.equal(declared.status, 413);
  const upload = await raw(port, { method: 'POST', path: `/${token}/upload`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.txt', mediaType: 'text/plain', data: Buffer.alloc(5000).toString('base64') }) });
  assert.equal(upload.status, 413);
  const notJson = await raw(port, { method: 'POST', path: `/${token}/answer`, headers: { 'content-type': 'application/json' }, body: '{not json' });
  assert.equal(notJson.status, 400);
  // Nothing reached the app.
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(countText(page.tree()), 'Count 0');
  // The same message with the right type does.
  const ok = await raw(port, { method: 'POST', path, headers: { 'content-type': 'application/json; charset=utf-8' }, body: message });
  assert.equal(ok.status, 204);
  await page.treeWhere((tree) => countText(tree) === 'Count 1');
});

test('the page and its script carry a strict policy and no CORS headers', async (t) => {
  const { port, token } = await started(t);
  const page = await raw(port, { path: `/${token}/` });
  assert.equal(page.status, 200);
  const csp = String(page.headers['content-security-policy']);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.doesNotMatch(page.body, /<script>|<script [^>]*>[^<]/, 'no inline script');
  // An empty icon in the page itself, so the browser does not ask the server for one; the policy allows data: images.
  assert.match(page.body, /<link rel="icon" href="data:,">/);
  assert.match(csp, /img-src [^;]*\bdata:/);
  noCors(page);
  const script = await raw(port, { path: `/${token}/app.js` });
  assert.equal(script.status, 200);
  assert.match(String(script.headers['content-type']), /^text\/javascript/);
  assert.doesNotMatch(script.body, /\bnew Function\s*\(/);
  noCors(script);
});

test('stored files are served only to their instance, with a policy that runs nothing', async (t) => {
  const a = await started(t);
  const b = await started(t);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
  const up = await a.page.post('upload', JSON.stringify({ name: 'x.svg', mediaType: 'image/svg+xml', data: Buffer.from(svg).toString('base64') }));
  assert.equal(up.status, 200);
  const ref = JSON.parse(up.body) as { id: string; uri: string; name: string };
  assert.match(ref.uri, /^oad-file:/);
  const got = await raw(a.port, { path: `/${a.token}/files/${encodeURIComponent(ref.uri)}` });
  assert.equal(got.status, 200);
  assert.equal(got.body, svg);
  assert.match(String(got.headers['content-security-policy']), /^sandbox; default-src 'none'/);
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.match(String(got.headers['content-disposition']), /^attachment; filename="x.svg"/);
  const png = await a.page.post('upload', JSON.stringify({ name: 'p.png', mediaType: 'image/png', data: Buffer.from([137, 80, 78, 71]).toString('base64') }));
  const pngRef = JSON.parse(png.body) as { uri: string };
  const pngGot = await raw(a.port, { path: `/${a.token}/files/${encodeURIComponent(pngRef.uri)}` });
  assert.match(String(pngGot.headers['content-disposition']), /^inline;/);
  // Another instance never sees it, whatever reference it presents.
  const reference = await raw(b.port, { path: '/' });
  const other = await raw(b.port, { path: `/${b.token}/files/${encodeURIComponent(ref.uri)}` });
  assert.deepEqual(shape(other), shape(reference));
  const forged = await raw(a.port, { path: `/${a.token}/files/${encodeURIComponent(`oad-file:${ref.id}`)}` });
  assert.deepEqual(shape(forged), shape(await raw(a.port, { path: '/' })));
  const badName = await a.page.post('upload', JSON.stringify({ name: '../x', mediaType: 'text/plain', data: '' }));
  assert.equal(badName.status, 400);
  const badData = await a.page.post('upload', JSON.stringify({ name: 'x', mediaType: 'text/plain', data: 'not base64!' }));
  assert.equal(badData.status, 400);
});

test('no more event streams than allowed, and the others keep working', async (t) => {
  const { running, page, port, token } = await started(t, { limits: { streams: 2 } });
  const second = await HeadlessPage.open(running.url);
  t.after(() => second.close());
  const third = await raw(port, { path: `/${token}/events`, headers: { accept: 'text/event-stream' } });
  assert.equal(third.status, 503);
  await page.session!.event(byId(page.tree(), 'bump').key, 'press', {});
  await page.treeWhere((tree) => countText(tree) === 'Count 1');
  second.close();
  await new Promise((r) => setTimeout(r, 100));
  const fourth = await HeadlessPage.open(running.url);
  t.after(() => fourth.close());
  await fourth.ready();
  assert.equal(countText(fourth.tree()), 'Count 1');
});

test('the view protocol ignores what it does not define and cannot be used to name state', async (t) => {
  const { port, token, page } = await started(t);
  const path = `/${token}/view/${page.connection}`;
  const send = (m: unknown): Promise<RawResponse> => raw(port, { method: 'POST', path, headers: { 'content-type': 'application/json' }, body: JSON.stringify(m) });
  for (const m of [
    { v: 1, type: 'event', id: 1, key: '/surfaces/visual/views/home/body', name: 'press', payload: {}, locals: { x: 1 } },
    { v: 1, type: 'input', id: 2, key: byId(page.tree(), 'note').key, prop: 'state.count', value: 99 },
    { v: 1, type: 'dispatch', id: 3, pointer: '/actions/reset' },
    { v: 2, type: 'event', id: 4 },
    'garbage',
  ]) {
    const r = await send(m);
    assert.equal(r.status, 204);
  }
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(countText(page.tree()), 'Count 0');
  assert.equal(page.open('confirm').length, 0);
});

/** Sends request text as it is, over a plain socket, and returns the whole response. */
function rawSocket(port: number, text: string): Promise<string> {
  return new Promise((resolveText, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect({ host: '127.0.0.1', port }, () => socket.write(text));
    socket.on('data', (c: Buffer) => chunks.push(c));
    socket.on('end', () => resolveText(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
    socket.setTimeout(5000, () => socket.destroy(new Error('no answer')));
  });
}

/** A response without its Date line, for comparing two answers. */
function withoutDate(response: string): string {
  return response.replace(/\r\nDate: [^\r]*/i, '');
}

test('a request that repeats the Host header gets the same 404 as every other refusal', async (t) => {
  const { port, token, page } = await started(t);
  const good = `127.0.0.1:${port}`;
  const send = (headers: string): Promise<string> => rawSocket(port, `GET /${token}/ HTTP/1.1\r\n${headers}Connection: close\r\n\r\n`);
  const allowed = await send(`Host: ${good}\r\n`);
  assert.match(allowed, /^HTTP\/1\.1 200 /);
  const reference = await rawSocket(port, `GET / HTTP/1.1\r\nHost: ${good}\r\nConnection: close\r\n\r\n`);
  assert.match(reference, /^HTTP\/1\.1 404 /);
  for (const headers of [`Host: ${good}\r\nHost: evil.example\r\n`, `Host: evil.example\r\nHost: ${good}\r\n`, `Host: ${good}\r\nhost: ${good}\r\n`, `Host: ${good}\r\nOrigin: http://${good}\r\nOrigin: http://evil.example\r\n`]) {
    const r = await send(headers);
    assert.equal(withoutDate(r), withoutDate(reference), JSON.stringify(headers));
  }
  assert.equal(countText(page.tree()), 'Count 0');
});
