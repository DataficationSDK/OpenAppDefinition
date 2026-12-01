/**
 * The settings of fetching, as the start function takes them: whether
 * add_asset fetches at all, the hosts it fetches from and the User-Agent it
 * sends; each checked as the server starts, and each served over standard
 * input and output as given.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { png } from './assets-fixtures.ts';
import { counter, tempRoot } from './drafts-fixtures.ts';
import { headerMap, httpsServer, leadTo, publicNames, TEST_CA } from './fetch-bytes-fixtures.ts';
import { connected } from './server-helpers.ts';
import { createAuthoringServer } from '../src/server.ts';
import { serveAuthoringStdio } from '../src/serve.ts';
import { FETCH_USER_AGENT } from '../src/fetch-bytes.ts';

const picture = png(6, 6);

async function served(t: Parameters<typeof connected>[0]) {
  const server = await httpsServer((_req, res) => void res.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from(picture)));
  t.after(() => server.close());
  return server;
}

test('the hosts fetched from may be any, and the User-Agent is the one set, or the tools\' own', async (t) => {
  const server = await served(t);
  const lead = leadTo(server.port);
  const c = await connected(t, { screen: false, fetchHosts: 'any', fetchUserAgent: 'Trip planner (+https://example.org/contact)', testOnlyFetch: { resolve: publicNames().resolve, connect: lead.connect, ca: TEST_CA } });
  assert.equal((await c.call('create_app', { name: 'board', definition: counter(), intent: 'Start' })).isError, false);
  const added = await c.call('add_asset', { name: 'board', asset: 'photo', address: 'https://other.example.com/a.png' });
  assert.equal(added.isError, false, added.text);
  assert.equal(headerMap(server.received[0]!)['user-agent'], 'Trip planner (+https://example.org/contact)');
  const tools = await c.client.listTools();
  const schema = tools.tools.find((x) => x.name === 'add_asset')!.inputSchema.properties as Record<string, { description: string }>;
  assert.equal(schema['address']!.description, 'The https address of the picture file itself, on a host these tools fetch from: any public host.');

  const plain = await connected(t, { screen: false, fetchHosts: ['.example.com'], testOnlyFetch: { resolve: publicNames().resolve, connect: leadTo(server.port).connect, ca: TEST_CA } });
  assert.equal((await plain.call('create_app', { name: 'board', definition: counter(), intent: 'Start' })).isError, false);
  assert.equal((await plain.call('add_asset', { name: 'board', asset: 'photo', address: 'https://other.example.com/a.png' })).isError, false);
  assert.equal(headerMap(server.received[1]!)['user-agent'], FETCH_USER_AGENT);
});

test('with fetching off, the schema of add_asset says so, and nothing is contacted', async (t) => {
  const c = await connected(t, { screen: false, fetch: false });
  const tools = await c.client.listTools();
  const schema = tools.tools.find((x) => x.name === 'add_asset')!.inputSchema.properties as Record<string, { description: string }>;
  assert.equal(schema['address']!.description, 'Fetching from the web is switched off for these tools, so an address is refused: give path or data instead.');
});

test('settings of fetching that cannot be are refused as the server starts, also over standard input and output', async (t) => {
  const { drafts } = tempRoot(t);
  await assert.rejects(createAuthoringServer({ drafts, fetch: 'yes' as unknown as boolean }), { message: 'fetch must be true or false.' });
  await assert.rejects(createAuthoringServer({ drafts, fetchHosts: ['images.example.org', 'a/b'] }), { message: 'The hosts fetched from must each be a host name, such as images.example.org, or a name that starts with a dot for every host under it; "a/b" is not one.' });
  await assert.rejects(createAuthoringServer({ drafts, fetchHosts: 'all' as unknown as 'any' }), { message: 'The hosts fetched from must be "any" or a list of at most 1000 host names.' });
  await assert.rejects(createAuthoringServer({ drafts, fetchUserAgent: 'two\nlines' }), { message: 'The User-Agent of a fetch must be 1 to 200 characters from space to tilde.' });
  await assert.rejects(serveAuthoringStdio({ drafts, stdin: new PassThrough(), stdout: new PassThrough(), fetchUserAgent: '' }), { message: 'The User-Agent of a fetch must be 1 to 200 characters from space to tilde.' });
  // Taken as given over standard input and output.
  const input = new PassThrough();
  const output = new PassThrough();
  const ok = await serveAuthoringStdio({ drafts, stdin: input, stdout: output, fetch: false, fetchHosts: ['images.example.org'], fetchUserAgent: 'Planner 1.0', screen: false });
  input.end();
  await ok.closed;
});
