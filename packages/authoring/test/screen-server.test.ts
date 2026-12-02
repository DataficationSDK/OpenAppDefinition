import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server';
import { CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { PAGE_KEY_SLOT, SCREEN_EXTENSION, SCREEN_MIME_TYPE, SCREEN_SERVER_CAPABILITIES, clientDrawsScreens, fallbackScreenHtml, isScreenUri, keySlots, screenContent, screenResource, screenToolMeta } from '../src/screen-server.ts';
import { cleanText } from '../src/screen/words.ts';

const PAGE = { html: '<!doctype html><html><head><meta charset="utf-8"><title>screen</title></head><body><script>1</script></body></html>', hash: '0123456789abcdef0123' };

/** A small server that carries the screen with the helpers, the way the tool server would. */
async function pair(t: { after(fn: () => Promise<void>): void }, clientCapabilities: Record<string, unknown>) {
  const screen = screenResource(PAGE);
  const server = new Server({ name: 'screen-test', version: '1.0.0' }, { capabilities: { tools: {}, resources: {}, ...SCREEN_SERVER_CAPABILITIES } });
  const draws = () => clientDrawsScreens(server.getClientCapabilities());
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tool: Tool = { name: 'show_app', description: 'Shows the app.', inputSchema: { type: 'object', properties: {} } };
    if (draws()) tool._meta = screenToolMeta(screen.uri);
    return { tools: [tool] };
  });
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: draws() ? [screen.entry] : [] }));
  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    if (!isScreenUri(req.params.uri)) throw new McpError(-32002, 'no such resource');
    return screen.read;
  });
  server.setRequestHandler(CallToolRequestSchema, async (): Promise<CallToolResult> => {
    const result: CallToolResult = { content: [{ type: 'text', text: 'The app tasks is at http://127.0.0.1:4100/tasks/.' }] };
    if (draws()) {
      result.structuredContent = screenContent({ app: 'tasks', definition: { oad: '0.2', name: 'Tasks', notes: undefined }, sample: { tasks: [] }, version: '3', address: 'http://127.0.0.1:4100/tasks/' }) as unknown as Record<string, unknown>;
      result._meta = screenToolMeta(screen.uri);
    }
    return result;
  });
  const client = new Client({ name: 'test-host', version: '1.0.0' }, { capabilities: clientCapabilities });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  t.after(async () => {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
  });
  return { client, server, screen };
}

test('a client that declares the extension lists the tool with its screen, reads the page, and gets the screen data', async (t) => {
  const { client, screen } = await pair(t, { extensions: { [SCREEN_EXTENSION]: { mimeTypes: [SCREEN_MIME_TYPE] } } });
  assert.deepEqual(client.getServerCapabilities()?.['extensions'], { [SCREEN_EXTENSION]: {} });
  const { tools } = await client.listTools();
  assert.deepEqual(tools[0]!._meta, { ui: { resourceUri: 'ui://oad-author/screen-0123456789ab.html' }, 'ui/resourceUri': 'ui://oad-author/screen-0123456789ab.html' });
  const { resources } = await client.listResources();
  assert.deepEqual(resources, [
    { uri: screen.uri, name: 'oad-screen', title: 'App screen', description: screen.entry.description, mimeType: 'text/html;profile=mcp-app', _meta: { ui: { prefersBorder: true } } },
  ]);
  const read = await client.readResource({ uri: screen.uri });
  assert.deepEqual(read.contents, [{ uri: screen.uri, mimeType: 'text/html;profile=mcp-app', text: PAGE.html, _meta: { ui: { prefersBorder: true } } }]);
  const result = (await client.callTool({ name: 'show_app', arguments: {} })) as CallToolResult;
  assert.deepEqual(result.structuredContent, { oadScreen: 1, app: 'tasks', definition: { oad: '0.2', name: 'Tasks' }, sample: { tasks: [] }, version: '3', address: 'http://127.0.0.1:4100/tasks/' });
  assert.match((result.content[0] as { text: string }).text, /127\.0\.0\.1:4100/);
});

test('a client without the extension sees a plain tool and no screen', async (t) => {
  const { client } = await pair(t, {});
  const { tools } = await client.listTools();
  assert.equal(tools[0]!._meta, undefined);
  assert.deepEqual((await client.listResources()).resources, []);
  const result = (await client.callTool({ name: 'show_app', arguments: {} })) as CallToolResult;
  assert.equal(result.structuredContent, undefined);
});

test('the client must list the page\'s media type', () => {
  assert.equal(clientDrawsScreens({ extensions: { [SCREEN_EXTENSION]: { mimeTypes: [SCREEN_MIME_TYPE] } } }), true);
  assert.equal(clientDrawsScreens({ extensions: { [SCREEN_EXTENSION]: { mimeTypes: ['text/html'] } } }), false);
  assert.equal(clientDrawsScreens({ extensions: { [SCREEN_EXTENSION]: {} } }), false);
  assert.equal(clientDrawsScreens({ extensions: { 'io.example/other': { mimeTypes: [SCREEN_MIME_TYPE] } } }), false);
  assert.equal(clientDrawsScreens({ experimental: { [SCREEN_EXTENSION]: { mimeTypes: [SCREEN_MIME_TYPE] } } }), false);
  assert.equal(clientDrawsScreens(undefined), false);
  assert.equal(clientDrawsScreens('yes'), false);
});

test('the resource address follows the page\'s hash and asks for nothing', () => {
  const a = screenResource({ html: '<!doctype html><p>a', hash: 'aaaaaaaaaaaaZZZ' });
  const b = screenResource({ html: '<!doctype html><p>b', hash: 'bbbbbbbbbbbbZZZ' });
  assert.equal(a.uri, 'ui://oad-author/screen-aaaaaaaaaaaa.html');
  assert.notEqual(a.uri, b.uri);
  assert.deepEqual(a.read.contents[0]._meta, { ui: { prefersBorder: true } });
  assert.equal(JSON.stringify(a).includes('csp'), false);
  assert.equal(JSON.stringify(a).includes('domain'), false);
  assert.equal(screenResource({ html: 'x', hash: 'sha256-Ab3_-xYz0123456789qwerty' }).uri, 'ui://oad-author/screen-Ab3_-xYz0123.html');
  assert.notEqual(screenResource({ html: 'x', hash: 'sha256-AAAAAAAAAAAAAAAA' }).uri, screenResource({ html: 'x', hash: 'sha256-BBBBBBBBBBBBBBBB' }).uri);
  assert.throws(() => screenResource({ html: 'x', hash: 'sha256-short' }), TypeError);
  assert.throws(() => screenResource({ html: 'x', hash: 'short' }), TypeError);
  assert.throws(() => screenResource({ html: 'x', hash: '../../../etc/passwd' }), TypeError);
  assert.equal(isScreenUri(a.uri), true);
  assert.equal(isScreenUri('ui://oad-author/screen-aaaaaaaaaaaa.html?x'), false);
  assert.equal(isScreenUri('ui://other/screen-aaaaaaaaaaaa.html'), false);
  assert.throws(() => screenToolMeta('https://example.com/'), TypeError);
});

test('the screen data is plain JSON with undefined members left out', () => {
  const d = screenContent({ app: 'tasks', definition: { a: 1, b: undefined, c: [1, 'x', null, { d: true }] }, sample: undefined, version: undefined, address: undefined });
  assert.deepEqual(d, { oadScreen: 1, app: 'tasks', definition: { a: 1, c: [1, 'x', null, { d: true }] } });
  assert.equal('sample' in d, false);
  const source = { list: [1] };
  const copy = screenContent({ app: 'tasks', definition: source });
  source.list.push(2);
  assert.deepEqual(copy.definition, { list: [1] });
  assert.throws(() => screenContent({ app: 'tasks', definition: { when: new Date() } }), TypeError);
  assert.throws(() => screenContent({ app: 'tasks', definition: { n: Number.NaN } }), TypeError);
  assert.throws(() => screenContent({ app: 'tasks', definition: { f: () => 1 } }), TypeError);
  assert.throws(() => screenContent({ app: 'tasks', definition: { n: 1n } }), TypeError);
  const loop: Record<string, unknown> = {};
  loop['self'] = loop;
  assert.throws(() => screenContent({ app: 'tasks', definition: loop }), TypeError);
  let deep: unknown = 1;
  for (let i = 0; i < 300; i++) deep = [deep];
  assert.throws(() => screenContent({ app: 'tasks', definition: deep }), TypeError);
  assert.throws(() => screenContent({ app: '', definition: {} }), TypeError);
  // The same object twice is fine: only a loop is refused.
  const shared = { x: 1 };
  assert.deepEqual(screenContent({ app: 'tasks', definition: { a: shared, b: shared } }).definition, { a: { x: 1 }, b: { x: 1 } });
});

test('the fallback page says what happened, shows the reason cleaned, and holds no script', () => {
  const html = fallbackScreenHtml('<script>alert(1)</script>\u202e bad\nline ' + 'x'.repeat(1000));
  assert.match(html, /^<!doctype html>/);
  assert.ok(html.includes("The app's screen could not be drawn here. Ask in the chat to open the app in your browser."));
  assert.equal(/<script/i.test(html), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(html.includes('\u202e'), false);
  assert.ok(html.length < 1500);
  assert.equal(fallbackScreenHtml(undefined).includes('class="why"'), false);
});

// The same rows stand in every package that cleans app text.
test('app text put into the screen\'s sentences keeps the joiners of Persian and joined emoji, and loses the direction marks and isolates', () => {
  const persian = 'می\u200cخواهم';
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
  assert.equal(cleanText(persian, 100), persian);
  assert.equal(cleanText(family, 100), family);
  assert.equal(cleanText('\u200f555 123 4567', 100), '555 123 4567');
  assert.equal(cleanText('a\u200eb\u061cc\u2068d\u2069e\u202ef', 100), 'abcdef');
  assert.equal(cleanText('a\u200bb\u2060c\ufeffd', 100), 'abcd');
  const page = fallbackScreenHtml(`${persian} ${family} \u200f555\u2066 1\u2069`);
  assert.ok(page.includes(`${persian} ${family} 555 1`), 'the fallback page keeps the joiners and loses the marks and isolates');
});

test('with a page key, the one place for it in the page is filled and the address is named by the page\'s hash and the key; a page with no place or two is left as built', () => {
  const page = { html: `<!doctype html><head>${PAGE_KEY_SLOT}</head><p>a`, hash: 'sha256-Ab3_-xYz0123456789qwerty' };
  const key = 'k'.repeat(43);
  const keyed = screenResource(page, key);
  assert.equal(keyed.read.contents[0].text, `<!doctype html><head><meta name="oad-page-key" content="${key}"></head><p>a`);
  assert.equal(keyed.uri, `ui://oad-author/screen-${createHash('sha256').update(`${page.hash}\n${key}`).digest('base64url').slice(0, 12)}.html`);
  assert.equal(isScreenUri(keyed.uri), true);
  assert.notEqual(keyed.uri, screenResource(page).uri);
  assert.notEqual(keyed.uri, screenResource(page, 'j'.repeat(43)).uri);
  // The address is named by the key and the hash, not by the page's text.
  assert.equal(screenResource({ ...page, html: `${page.html}b` }, key).uri, keyed.uri);
  // The entry says nothing of the key, and only what is true wherever the page is drawn.
  assert.equal(JSON.stringify(keyed.entry).includes(key), false);
  assert.equal(keyed.entry.description, 'Shows the app a tool answered with.');
  // Without a key, as before; with no place or two, the page as built under that same address.
  assert.equal(screenResource(page).read.contents[0].text, page.html);
  assert.equal(screenResource(page).uri, 'ui://oad-author/screen-Ab3_-xYz0123.html');
  for (const html of ['<p>none', `${PAGE_KEY_SLOT}${PAGE_KEY_SLOT}`, `${PAGE_KEY_SLOT}<p>${PAGE_KEY_SLOT}`]) {
    const r = screenResource({ html, hash: page.hash }, key);
    assert.equal(r.read.contents[0].text, html);
    assert.equal(r.uri, 'ui://oad-author/screen-Ab3_-xYz0123.html');
  }
  assert.deepEqual([keySlots('<p>'), keySlots(PAGE_KEY_SLOT), keySlots(PAGE_KEY_SLOT.repeat(3))], [0, 1, 2]);
  // A key of another shape is never written into a page.
  for (const bad of ['short', `${key}x`, `${key.slice(0, 42)}"`]) assert.throws(() => screenResource(page, bad), TypeError);
});
