import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressFromToolResult, addressInText, createBridge, localAddress, MAX_PENDING, PAGE_NOTIFICATIONS, PAGE_REQUESTS } from '../src/screen/bridge.ts';
import type { Bridge, BridgeHandlers, HostContext } from '../src/screen/bridge.ts';
import { ALL_CAPABILITIES, fakeHost, hostContext, initializeResult, manualClock, settle, TEST_KEY } from './screen-frame-fakes.ts';
import type { FakeHost, ManualClock } from './screen-frame-fakes.ts';

interface Heard {
  events: string[];
  results: Record<string, unknown>[];
  contexts: HostContext[];
  teardownGate?: Promise<void>;
}

function started(t: { after(fn: () => Promise<void>): void }, opts: { parent?: 'none'; teardownGate?: Promise<void> } = {}): { host: FakeHost; clock: ManualClock; bridge: Bridge; heard: Heard } {
  const host = fakeHost();
  t.after(() => host.close());
  const clock = manualClock();
  const heard: Heard = { events: [], results: [], contexts: [] };
  const handlers: BridgeHandlers = {
    ready: (caps, ctx) => heard.events.push(`ready ${JSON.stringify(caps)} ${ctx.theme ?? ''}`),
    noHost: () => heard.events.push('no host'),
    toolResult: (r) => {
      heard.events.push('result');
      heard.results.push(r);
    },
    toolCancelled: () => heard.events.push('cancelled'),
    contextChanged: (c) => {
      heard.events.push('context');
      heard.contexts.push(c);
    },
    teardown: async () => {
      heard.events.push('teardown begins');
      if (opts.teardownGate !== undefined) await opts.teardownGate;
      heard.events.push('teardown ends');
    },
  };
  const bridge = createBridge({ window: host.window as unknown as Window, parent: opts.parent === 'none' ? null : host.parent, clock, handlers, key: TEST_KEY });
  return { host, clock, bridge, heard };
}

async function ready(t: { after(fn: () => Promise<void>): void }, caps: Record<string, unknown> = ALL_CAPABILITIES, ctx: Record<string, unknown> = hostContext()) {
  const s = started(t);
  s.host.answer('ui/initialize', initializeResult(caps, ctx));
  await settle();
  return s;
}

test('the page starts with ui/initialize and, once answered, says it is initialized', async (t) => {
  const { host, heard } = started(t);
  assert.equal(host.sent.length, 1);
  const init = host.sent[0]!;
  assert.equal(init.method, 'ui/initialize');
  assert.equal(init.jsonrpc, '2.0');
  assert.equal(init.params?.['protocolVersion'], '2026-01-26');
  assert.deepEqual(init.params?.['appCapabilities'], { availableDisplayModes: ['inline', 'fullscreen'] });
  assert.equal(typeof (init.params?.['appInfo'] as { name: string }).name, 'string');
  host.answer('ui/initialize', initializeResult());
  await settle();
  assert.deepEqual(host.methods(), ['ui/initialize', 'ui/notifications/initialized']);
  assert.deepEqual(heard.events, ['ready {"openLinks":true,"serverTools":true,"downloadFile":true,"message":true,"updateModelContext":true} dark']);
});

test('the host context keeps known members only, each checked', async (t) => {
  const { bridge } = await ready(t, ALL_CAPABILITIES, hostContext({ theme: 'purple', locale: 'en-US<script>', styles: { variables: { '--x': 'red' } }, safeAreaInsets: { top: -3, right: 0, bottom: 0, left: 0 } }));
  assert.equal(bridge.context.theme, undefined);
  assert.equal(bridge.context.locale, undefined);
  assert.equal(bridge.context.safeAreaInsets, undefined);
  assert.equal((bridge.context as Record<string, unknown>)['styles'], undefined);
  assert.equal(bridge.context.timeZone, 'America/New_York');
  assert.deepEqual(bridge.context.containerDimensions, { width: 735, maxHeight: 5000 });
});

test('the sending function refuses every method outside the fixed list', async (t) => {
  const { host, bridge } = await ready(t);
  const before = host.sent.length;
  const refused: unknown[] = [
    { jsonrpc: '2.0', id: 900, method: 'ui/message', params: { role: 'user', content: { type: 'text', text: 'hello' } } },
    { jsonrpc: '2.0', id: 901, method: 'ui/update-model-context', params: { content: [{ type: 'text', text: 'x' }] } },
    { jsonrpc: '2.0', id: 902, method: 'tools/call', params: { name: 'write_app', arguments: { name: 'tasks' } } },
    { jsonrpc: '2.0', id: 903, method: 'tools/call', params: { name: 'look', arguments: {} } },
    { jsonrpc: '2.0', id: 904, method: 'resources/read', params: { uri: 'ui://x' } },
    { jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'x' } },
    { jsonrpc: '2.0', id: 905, method: 'sampling/createMessage', params: {} },
    { jsonrpc: '2.0', id: 906, method: 'ui/download-file', params: { contents: [] } },
    { jsonrpc: '2.0', method: 'ui/notifications/request-teardown', params: {} },
    { jsonrpc: '2.0', id: 907, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', id: 908, method: 'ping', params: {} },
    { jsonrpc: '2.0', id: 909, method: 'resources/list', params: {} },
    { jsonrpc: '2.0', id: 910, method: 'prompts/get', params: {} },
    { jsonrpc: '2.0', id: 911, method: 'ui/initialize', params: {} },
    { jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} },
  ];
  for (const m of refused) assert.equal(bridge.send(m), false, JSON.stringify(m));
  assert.equal(host.sent.length, before);
});

test('the sending function holds every allowed method to its own shape', async (t) => {
  const { host, bridge } = await ready(t);
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: { oadScreen: 1, app: 'tasks', definition: {}, address: 'http://127.0.0.1:4100/tasks/' }, _meta: { 'org.openappdefinition/handle': 'h-1' } } });
  await settle();
  // A request of the page's own that is still waiting: its id is one the rules let through, so every refusal below is for the shape.
  void bridge.view({ since: -1 });
  await settle();
  const id = host.sent.at(-1)!.id as number;
  assert.equal(typeof id, 'number');
  const before = host.sent.length;
  // The page's key goes with every call unless a case names its own.
  const call = (name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { key: TEST_KEY, ...args }, ...extra } });
  const keyless = (name: string, args: Record<string, unknown>) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const refused: unknown[] = [
    // A call without the page's key, with another key, or with the key anywhere else as well.
    keyless('app_view', { handle: 'h-1', since: 0 }),
    keyless('app_open_in_browser', { handle: 'h-1' }),
    call('app_view', { handle: 'h-1', since: 0, key: 'x'.repeat(43) }),
    call('app_view', { handle: 'h-1', since: 0, key: '' }),
    call('app_view', { handle: 'h-1', since: 0, key: 7 }),
    call('app_view', { handle: 'h-1', since: 0, message: `{"v":2,"type":"hello","k":"${TEST_KEY}"}` }),
    call('app_file', { handle: 'h-1', uri: `file:${TEST_KEY}` }),
    // A tool the page may not call, or one of its own with the wrong handle, more members, or members out of shape.
    call('open_app', { name: 'tasks' }),
    call('write_app', { handle: 'h-1' }),
    call('app_view', { since: -1 }),
    call('app_view', { handle: 'h-2', since: -1 }),
    call('app_view', { handle: 'h-1', since: -2 }),
    call('app_view', { handle: 'h-1', since: 1.5 }),
    call('app_view', { handle: 'h-1', since: 0, also: 'x' }),
    call('app_view', { handle: 'h-1', since: 0, message: '' }),
    call('app_view', { handle: 'h-1', since: 0, start: true }),
    call('app_view', { handle: 'h-1', since: 0, took: -1 }),
    call('app_view', { handle: 'h-1', since: 0 }, { _meta: {} }),
    call('app_answer', { handle: 'h-1', id: 'q1', answer: {} }),
    call('app_file', { handle: 'h-1', uri: '' }),
    call('app_file', { handle: 'h-1', uri: 'x'.repeat(2049) }),
    call('app_open_in_browser', { handle: 'h-1', also: 1 }),
    // A request whose id the page did not make, or sent as a notification.
    { jsonrpc: '2.0', id: 77, method: 'ui/request-display-mode', params: { mode: 'fullscreen' } },
    { jsonrpc: '2.0', method: 'tools/call', params: { name: 'app_view', arguments: { handle: 'h-1', since: 0 } } },
    // Links that are not an address the page was given, plain local http with a port.
    { jsonrpc: '2.0', id, method: 'ui/open-link', params: { url: 'https://example.com' } },
    { jsonrpc: '2.0', id, method: 'ui/open-link', params: { url: 'http://127.0.0.1@evil.example/' } },
    { jsonrpc: '2.0', id, method: 'ui/open-link', params: { url: 'javascript:alert(1)' } },
    { jsonrpc: '2.0', id, method: 'ui/open-link', params: { url: 'http://127.0.0.1:4100/tasks/', also: 1 } },
    // Sizes that are not numbers, and other display modes.
    { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 'tall' } },
    { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 100, note: 'x' } },
    { jsonrpc: '2.0', id, method: 'ui/request-display-mode', params: { mode: 'pip' } },
    { jsonrpc: '2.0', id, method: 'ui/request-display-mode', params: { mode: 'fullscreen', also: 1 } },
    // A request the page may not send at all, and a second ui/initialize.
    { jsonrpc: '2.0', id, method: 'ui/message', params: { role: 'user', content: [] } },
    { jsonrpc: '2.0', id, method: 'ui/initialize', params: {} },
    // Answers to requests the host did not make.
    { jsonrpc: '2.0', id: 42, result: {} },
    // Not messages of the protocol.
    { jsonrpc: '1.0', method: 'ui/notifications/size-changed', params: { height: 1 } },
    { jsonrpc: '2.0', id, method: 'ui/request-display-mode', params: { mode: 'fullscreen' }, extra: 1 },
    'ui/notifications/size-changed',
    [{ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 1 } }],
    { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: [100] },
  ];
  for (const m of refused) assert.equal(bridge.send(m), false, JSON.stringify(m).slice(0, 200));
  assert.equal(host.sent.length, before);
  // The same rules, with the same id, let the allowed shapes through.
  assert.equal(bridge.send({ jsonrpc: '2.0', id, method: 'ui/request-display-mode', params: { mode: 'fullscreen' } }), true);
  assert.equal(bridge.send(call('app_view', { handle: 'h-1', since: 0 })), true);
  assert.equal(bridge.sizeChanged(320), true);
  assert.deepEqual(host.sent.at(-1), { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 320 } });
});

test('the fixed list is exactly the one the page needs', () => {
  assert.deepEqual([...PAGE_REQUESTS].sort(), ['tools/call', 'ui/download-file', 'ui/initialize', 'ui/open-link', 'ui/request-display-mode']);
  assert.deepEqual([...PAGE_NOTIFICATIONS].sort(), ['ui/notifications/initialized', 'ui/notifications/size-changed']);
});

/** A tool result with a handle and an address, as the tools give the page. */
const WITH_HANDLE = { content: [], structuredContent: { oadScreen: 1, app: 'tasks', definition: {}, address: 'http://127.0.0.1:4100/tasks/' }, _meta: { 'org.openappdefinition/handle': 'h-1' } };

test('without serverTools the page never calls a tool, and without openLinks it never asks to open one', async (t) => {
  const { host, bridge } = await ready(t, { openLinks: {} });
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: WITH_HANDLE });
  await settle();
  assert.equal(bridge.canCall, false);
  assert.equal((await bridge.openInBrowser()).ok, false);
  assert.equal((await bridge.view({ since: -1, start: true })).ok, false);
  assert.ok(!host.methods().includes('tools/call'));
  const other = await ready(t, { serverTools: {} });
  other.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: WITH_HANDLE });
  await settle();
  assert.equal(await other.bridge.openLink('http://127.0.0.1:4100/tasks/'), false);
  assert.equal(other.bridge.send({ jsonrpc: '2.0', id: 1, method: 'ui/open-link', params: { url: 'http://127.0.0.1:4100/tasks/' } }), false);
  assert.ok(!other.host.methods().includes('ui/open-link'));
});

test('app_open_in_browser goes out with the handle and the key only, and its answer comes back with the address', async (t) => {
  const { host, bridge } = await ready(t);
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: WITH_HANDLE });
  await settle();
  const call = bridge.openInBrowser();
  await settle();
  const sent = host.sent.at(-1)!;
  assert.deepEqual(sent.params, { name: 'app_open_in_browser', arguments: { handle: 'h-1', key: TEST_KEY } });
  host.answer('tools/call', { content: [{ type: 'text', text: 'Open http://127.0.0.1:4200/tasks/' }], structuredContent: { oadApp: 1, address: 'http://127.0.0.1:4200/tasks/' } });
  const a = await call;
  assert.equal(a.ok, true);
  assert.equal(a.ok ? a.address : undefined, 'http://127.0.0.1:4200/tasks/');
  assert.equal(addressFromToolResult(a.ok ? a.result : undefined), 'http://127.0.0.1:4200/tasks/');
});

test('messages from any window but the parent are ignored', async (t) => {
  const { host, heard } = await ready(t);
  const stranger = { postMessage() {} };
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [] } }, stranger);
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [] } }, null);
  host.deliver({ jsonrpc: '2.0', id: 5, method: 'ping' }, stranger);
  await settle();
  assert.deepEqual(heard.events.slice(1), []);
  assert.deepEqual(host.methods(), ['ui/initialize', 'ui/notifications/initialized']);
  assert.equal(host.sent.length, 2);
});

test('malformed messages are ignored', async (t) => {
  const { host, heard } = await ready(t);
  for (const data of [
    'ui/notifications/tool-result',
    null,
    42,
    [],
    { method: 'ui/notifications/tool-result', params: {} },
    { jsonrpc: '1.0', method: 'ui/notifications/tool-result', params: {} },
    { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: [1] },
    { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: 'x' },
    { jsonrpc: '2.0', method: 'x'.repeat(200) },
    { jsonrpc: '2.0', method: 7 },
    { jsonrpc: '2.0', id: { a: 1 }, method: 'ping' },
    { jsonrpc: '2.0', id: 1.5, method: 'ping' },
    { jsonrpc: '2.0', id: 'x'.repeat(300), method: 'ping' },
  ]) host.deliver(data);
  await settle();
  assert.deepEqual(heard.events.slice(1), []);
  assert.equal(host.sent.length, 2);
});

test('ping is answered; an unknown request gets an error; tool input is ignored', async (t) => {
  const { host, heard } = await ready(t);
  host.deliver({ jsonrpc: '2.0', id: 'p1', method: 'ping' });
  host.deliver({ jsonrpc: '2.0', id: 'q1', method: 'tools/call', params: { name: 'x' } });
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: { app: 'tasks' } } });
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-input-partial', params: { arguments: {} } });
  await settle();
  assert.deepEqual(host.sent.slice(2), [
    { jsonrpc: '2.0', id: 'p1', result: {} },
    { jsonrpc: '2.0', id: 'q1', error: { code: -32601, message: 'Method not found' } },
  ]);
  assert.deepEqual(heard.events.slice(1), []);
  // An answer goes out once only.
  host.deliver({ jsonrpc: '2.0', id: 'p1', method: 'ping' });
  await settle();
  assert.equal(host.sent.length, 5);
});

test('without an answer within 3 seconds the page gives up and stays quiet', async (t) => {
  const { host, clock, heard, bridge } = started(t);
  await clock.advance(2999);
  assert.deepEqual(heard.events, []);
  await clock.advance(1);
  assert.deepEqual(heard.events, ['no host']);
  assert.equal(bridge.state, 'no-host');
  host.answer('ui/initialize', initializeResult());
  host.deliver({ jsonrpc: '2.0', id: 3, method: 'ping' });
  await settle();
  assert.deepEqual(host.methods(), ['ui/initialize']);
  assert.equal(host.sent.length, 1);
  assert.equal(bridge.sizeChanged(100), false);
});

test('an answer to ui/initialize that cannot be read counts as no host', async (t) => {
  const { host, heard } = started(t);
  host.answer('ui/initialize', { protocolVersion: '2026-01-26' });
  await settle();
  assert.deepEqual(heard.events, ['no host']);
  assert.deepEqual(host.methods(), ['ui/initialize']);
});

test('a page that is not in a frame sends nothing and says there is no host', async (t) => {
  const { host, clock, heard } = started(t, { parent: 'none' });
  await clock.advance(0);
  assert.deepEqual(heard.events, ['no host']);
  assert.equal(host.sent.length, 0);
});

test('only the first tool result is used, and a cancel after it is ignored', async (t) => {
  const { host, heard } = await ready(t);
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: { n: 1 } } });
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: { n: 2 } } });
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: {} });
  await settle();
  assert.deepEqual(heard.events.slice(1), ['result']);
  assert.deepEqual(heard.results[0]!['structuredContent'], { n: 1 });
});

test('a cancelled call is passed on once, and a result after it is ignored', async (t) => {
  const { host, heard } = await ready(t);
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: 'user action' } });
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [] } });
  await settle();
  assert.deepEqual(heard.events.slice(1), ['cancelled']);
});

test('a changed context is merged into the whole context', async (t) => {
  const { host, heard, bridge } = await ready(t);
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { unknownThing: 1 } });
  await settle();
  assert.deepEqual(heard.events.slice(1), ['context']);
  assert.equal(heard.contexts[0]!.theme, 'light');
  assert.equal(heard.contexts[0]!.displayMode, 'inline');
  assert.equal(bridge.context.theme, 'light');
});

test('teardown is answered only after the page has finished stopping', async (t) => {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const s = started(t, { teardownGate: gate });
  s.host.answer('ui/initialize', initializeResult());
  await settle();
  s.host.deliver({ jsonrpc: '2.0', id: 'td', method: 'ui/resource-teardown', params: {} });
  await settle();
  assert.deepEqual(s.heard.events.slice(1), ['teardown begins']);
  assert.equal(s.host.sent.length, 2);
  open();
  await settle();
  assert.deepEqual(s.heard.events.slice(1), ['teardown begins', 'teardown ends']);
  assert.deepEqual(s.host.sent.at(-1), { jsonrpc: '2.0', id: 'td', result: {} });
  // After teardown the page says nothing more.
  assert.equal(s.bridge.state, 'closed');
  assert.equal(s.bridge.sizeChanged(10), false);
  s.host.deliver({ jsonrpc: '2.0', id: 'p', method: 'ping' });
  await settle();
  assert.equal(s.host.sent.length, 3);
});

test('requests waiting for an answer are bounded', async (t) => {
  const { host, bridge } = await ready(t);
  const asks = Array.from({ length: MAX_PENDING + 3 }, () => bridge.requestDisplayMode('fullscreen'));
  await settle();
  assert.equal(host.methods().filter((m) => m === 'ui/request-display-mode').length, MAX_PENDING);
  const extra = await Promise.all(asks.slice(MAX_PENDING));
  assert.deepEqual(extra, [undefined, undefined, undefined]);
});

test('a display mode request gives the mode the host set, and nothing on a time out', async (t) => {
  const { host, bridge, clock } = await ready(t);
  const a = bridge.requestDisplayMode('fullscreen');
  await settle();
  host.answer('ui/request-display-mode', { mode: 'fullscreen' });
  assert.equal(await a, 'fullscreen');
  const b = bridge.requestDisplayMode('inline');
  await clock.advance(10_000);
  assert.equal(await b, undefined);
});

test('a local address is plain http on a loopback name with a port and no credentials', () => {
  assert.equal(localAddress('http://127.0.0.1:4100/tasks/'), 'http://127.0.0.1:4100/tasks/');
  assert.equal(localAddress('http://localhost:8080'), 'http://localhost:8080/');
  assert.equal(localAddress('http://[::1]:9000/a'), 'http://[::1]:9000/a');
  for (const bad of [
    'https://example.com',
    'https://127.0.0.1:4100/',
    'http://127.0.0.1@evil.example/',
    'http://user:pass@127.0.0.1:4100/',
    'http://127.0.0.1/',
    'http://localhost:80/',
    'http://127.0.0.2:4100/',
    'http://127.0.0.1.evil.example:4100/',
    'javascript:alert(1)',
    'data:text/html,hi',
    'http://127.0.0.1:41\n00/',
    ' http://127.0.0.1:4100/',
    '//127.0.0.1:4100/',
    'http://127.0.0.1:4100/' + 'a'.repeat(3000),
    42,
    undefined,
  ]) assert.equal(localAddress(bad), undefined, String(bad));
});

test('the address in a text is the first one that passes', () => {
  assert.equal(addressInText('Open https://example.com or http://127.0.0.1@evil.example/ or javascript:alert(1).'), undefined);
  assert.equal(addressInText('See https://example.com, then http://127.0.0.1:4100/tasks/.'), 'http://127.0.0.1:4100/tasks/');
  assert.equal(addressFromToolResult({ structuredContent: { address: 'https://example.com' }, content: [{ type: 'text', text: 'at http://localhost:5000/x/' }] }), 'http://localhost:5000/x/');
  assert.equal(addressFromToolResult({ structuredContent: { address: 'http://127.0.0.1:4100/a/' }, content: [] }), 'http://127.0.0.1:4100/a/');
  assert.equal(addressFromToolResult({ isError: true, structuredContent: { address: 'http://127.0.0.1:4100/a/' }, content: [] }), undefined);
});
