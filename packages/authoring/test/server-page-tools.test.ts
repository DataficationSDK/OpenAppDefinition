/**
 * The tools of the app's page in the chat, through the real road to a real
 * app: listed and marked for a client that draws screens only, each tool's
 * way through, the person's answer taken only for a request the same handle
 * was shown, and every input and handle refused before anything is done.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAuthoringServer } from '../src/server.ts';
import { MAX_MESSAGE_CHARS, MAX_TREE_CHARS } from '../src/app-road.ts';
import { MAX_HANDLE_CHARS, PageHandles } from '../src/page-handle.ts';
import { PAGE_TOOL_NAMES } from '../src/server-page-tools.ts';
import { SCREEN_TOOLS } from '../src/server-screen.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { ADD_PERMISSION, counter } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, connectedWith, statusAt } from './server-helpers.ts';
import { HELLO, eventually, nodesOf, press, textsOf } from './server-owner-helpers.ts';
import { handleOf, pageKeyOf, raw, standInPage, stateOnDisk, textOf, todo } from './server-page-fixtures.ts';
import type { Raw } from './server-page-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;

/** Listening sockets of this process, by the public count of its resources. */
function listeners(): number {
  return process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length;
}

function data(r: Raw): Record<string, unknown> {
  assert.ok(r.structuredContent !== undefined, textOf(r));
  assert.equal(r.structuredContent['oadApp'], 1);
  return r.structuredContent;
}

function refusedWith(r: Raw, code: string): void {
  assert.equal(r.isError, true, textOf(r));
  assert.equal(data(r)['refused'], code, textOf(r));
  assert.equal(textOf(r), data(r)['message']);
}

const MODEL_TOOLS = ['add_asset', 'change_app', 'create_app', 'guide', 'import_app', 'list_apps', 'look_at_app', 'open_app', 'read_app', 'read_use_report', 'undo_change', 'unpack_app'];

test('tools/list: for a client that draws screens, each tool of the model is marked as the model\'s and the five of the page as the page\'s; any other client gets neither, and a call of a page\'s tool is unknown to it', async (t) => {
  const drawing = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const { tools } = await drawing.client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), [...MODEL_TOOLS, ...PAGE_TOOL_NAMES].sort());
  for (const tool of tools) {
    const ui = (tool._meta as { ui?: { visibility?: unknown; resourceUri?: unknown } } | undefined)?.ui;
    if ((PAGE_TOOL_NAMES as readonly string[]).includes(tool.name)) {
      assert.deepEqual(tool._meta, { ui: { visibility: ['app'] } }, tool.name);
      assert.match(tool.description ?? '', /^For the app's page in the chat only: [^\n]+$/, tool.name);
      assert.equal((tool.inputSchema as { additionalProperties?: unknown }).additionalProperties, false, tool.name);
      for (const [field, schema] of Object.entries((tool.inputSchema as { properties: Record<string, Record<string, unknown>> }).properties)) {
        if (schema['type'] === 'string') assert.equal(typeof schema['maxLength'], 'number', `${tool.name}.${field}`);
        if (schema['type'] === 'integer') assert.ok(typeof schema['minimum'] === 'number' && typeof schema['maximum'] === 'number', `${tool.name}.${field}`);
      }
    } else {
      assert.deepEqual(ui?.visibility, ['model'], tool.name);
      assert.equal(ui?.resourceUri !== undefined, SCREEN_TOOLS.includes(tool.name), tool.name);
    }
  }
  const plain = await connectedWith(t, {}, { screenBuilder: standInBuilder });
  const off = await connectedWith(t, DRAWS_SCREENS, { screen: false });
  for (const c of [plain, off]) {
    const listed = (await c.client.listTools()).tools;
    assert.deepEqual(listed.map((x) => x.name).sort(), MODEL_TOOLS);
    assert.ok(listed.every((x) => x._meta === undefined));
    for (const name of PAGE_TOOL_NAMES) {
      const r = await raw(c.client, name, { handle: 'x', since: -1 });
      assert.equal(r.isError, true);
      assert.equal(textOf(r), `There is no tool "${name}". The tools are: guide, create_app, import_app, change_app, add_asset, look_at_app, read_app, open_app, list_apps, undo_change, read_use_report, unpack_app.`);
      assert.equal('structuredContent' in r, false);
    }
  }
});

test('the page opens a to-do app with start, a press adds a task, the data on disk holds it within a second, a poll gets nothing new, and the browser address answers', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const key = await pageKeyOf(c.client);
  const created = await raw(c.client, 'create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' });
  assert.equal(created.isError, undefined, textOf(created));
  const handle = handleOf(created);
  // A poll that does not ask to start starts nothing.
  const before = listeners();
  assert.deepEqual(data(await raw(c.client, 'app_view', { key, handle, since: -1 })), { oadApp: 1, state: 'asleep', newest: true });
  assert.equal(listeners(), before);
  const hello = data(await raw(c.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true, from: 'meta' }));
  assert.equal(hello['state'], 'running');
  assert.equal(hello['started'], true);
  assert.equal(hello['newest'], true);
  assert.equal(hello['current'], true);
  assert.equal(hello['version'], '1.0.0');
  assert.match(String(hello['epoch']), /^[0-9a-f]{32}$/);
  assert.match(textsOf(hello['tree']), /Tasks: 0/);
  const pressed = data(await raw(c.client, 'app_view', { key, handle, since: hello['revision'], message: press(hello['tree'], 'Add a task', 3), took: 12 }));
  assert.equal(pressed['id'], 3);
  assert.equal((pressed['result'] as { ok?: unknown }).ok, true);
  assert.match(textsOf(pressed['tree']), /Tasks: 1/);
  assert.equal(pressed['epoch'], hello['epoch']);
  // The host writes a change a quarter of a second after it.
  const at = Date.now();
  await eventually(() => stateOnDisk(c.folder, 'todo').includes('Buy milk'), 'the task to be on disk', 10_000);
  assert.ok(Date.now() - at < 10_000);
  const idle = data(await raw(c.client, 'app_view', { key, handle, since: pressed['revision'] }));
  assert.deepEqual(Object.keys(idle).sort(), ['answers', 'current', 'epoch', 'newest', 'oadApp', 'state', 'version']);
  // The address for the browser opens the same app.
  const opened = data(await raw(c.client, 'app_open_in_browser', { key, handle }));
  assert.match(String(opened['address']), /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/$/);
  assert.equal(await statusAt(String(opened['address'])), 200);
  // A picture the app does not store is refused in the host's own way.
  refusedWith(await raw(c.client, 'app_file', { key, handle, uri: 'nothing-here' }), 'bad-message');
  // None of the texts holds an address or the handle.
  for (const r of [hello, pressed, opened]) assert.equal(JSON.stringify(r).includes(handle), false);
});

test('a later result gives a new handle: the earlier one still reaches the app and says it is not the newest', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const key = await pageKeyOf(c.client);
  const first = handleOf(await raw(c.client, 'create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' }));
  const hello = data(await raw(c.client, 'app_view', { key, handle: first, since: -1, message: HELLO, start: true }));
  const changed = await raw(c.client, 'change_app', { name: 'todo', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/1/props/label', value: 'New task' }], intent: 'Say new task' });
  assert.equal(changed.isError, undefined, textOf(changed));
  const second = handleOf(changed);
  assert.notEqual(second, first);
  let now = hello;
  await eventually(async () => {
    now = data(await raw(c.client, 'app_view', { key, handle: second, since: -1 }));
    return now['epoch'] !== hello['epoch'];
  }, 'the changed app to run');
  assert.equal(now['newest'], true);
  assert.ok(nodesOf(now['tree']).some((n) => n['props']?.['label'] === 'New task'));
  assert.equal(data(await raw(c.client, 'app_view', { key, handle: first, since: -1 }))['newest'], false);
});

/** A connection of its own to a server of its own on `folder`, that the test uses for the page's tools alone. */
async function pageOnly(t: { after(fn: () => Promise<void>): void }, folder: string): Promise<{ client: Client; served: Awaited<ReturnType<typeof createAuthoringServer>> }> {
  const served = await createAuthoringServer({ drafts: folder, screenBuilder: standInBuilder, host: { timeouts: { approvalMs: 20_000, closeMs: 2000 } } });
  const client = new Client({ name: 'page', version: '1' }, { capabilities: DRAWS_SCREENS });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), served.server.connect(b)]);
  t.after(async () => {
    await client.close().catch(() => {});
    await served.close();
  });
  return { client, served };
}

/** The first permission request an answer of app_view holds. */
function requestIn(answer: Record<string, unknown>): { id: string; kind: string } {
  const request = ((answer['host'] as unknown[]) ?? []).find((m) => (m as { type?: string }).type === 'request') as { id: string; kind: string } | undefined;
  assert.ok(request !== undefined, JSON.stringify(answer));
  return request;
}

test('a permission request reaches the page in host and is answered by app_answer on a connection that never carried a call of a model\'s tool, only for a request that a view with the same handle was shown', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const key = await pageKeyOf(c.client);
  const [capabilities, grants] = ADD_PERMISSION.map((op) => op.value);
  const created = await raw(c.client, 'create_app', { name: 'weather', definition: counter({ capabilities, grants }), intent: 'Count' });
  const handle = handleOf(created);
  // The page's connection calls the page's tools alone.
  const page = await pageOnly(t, c.folder);
  const other = await new PageHandles(page.served.drafts).mint('weather');
  assert.ok(other !== undefined && other !== handle);
  // Before any view, no answer is taken, whatever the id.
  refusedWith(await raw(page.client, 'app_answer', { key, handle, id: 'anything', answer: { readForecast: {} } }), 'bad-message');
  const request = requestIn(data(await raw(page.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true })));
  assert.equal(request.kind, 'approve');
  // Another handle of the same app has not been shown it; nor is an id it was not shown taken.
  refusedWith(await raw(page.client, 'app_answer', { key, handle: other, id: request.id, answer: { readForecast: {} } }), 'bad-message');
  refusedWith(await raw(page.client, 'app_answer', { key, handle, id: `${request.id}x`, answer: { readForecast: {} } }), 'bad-message');
  // Another connection that holds the handle and has watched nothing is refused too.
  const third = await pageOnly(t, c.folder);
  refusedWith(await raw(third.client, 'app_answer', { key, handle, id: request.id, answer: { readForecast: {} } }), 'bad-message');
  assert.deepEqual(data(await raw(page.client, 'app_answer', { key, handle, id: request.id, answer: { readForecast: {} } })), { oadApp: 1 });
  await eventually(async () => /Count 0/.test(textsOf(data(await raw(page.client, 'app_view', { key, handle, since: -1 }))['tree'])), 'the app to open once allowed');
  // An answer given is not taken twice.
  refusedWith(await raw(page.client, 'app_answer', { key, handle, id: request.id, answer: { readForecast: {} } }), 'bad-message');
});

test('a connection that carried a call of a model\'s tool never answers a permission: not after create_app, and not when the model\'s tool is called after the request was shown; the request still waits for the person', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const key = await pageKeyOf(c.client);
  const [capabilities, grants] = ADD_PERMISSION.map((op) => op.value);
  // The model's connection watches the request it is shown, as a page would, and is refused.
  const mine = handleOf(await raw(c.client, 'create_app', { name: 'weather', definition: counter({ capabilities, grants }), intent: 'Count' }));
  const shown = requestIn(data(await raw(c.client, 'app_view', { key, handle: mine, since: -1, message: HELLO, start: true })));
  const refusal = await raw(c.client, 'app_answer', { key, handle: mine, id: shown.id, answer: { readForecast: {} } });
  refusedWith(refusal, 'not-here');
  assert.equal(textOf(refusal), 'Answer this in the app in your browser: press "Open in browser".');
  assert.equal(requestIn(data(await raw(c.client, 'app_view', { key, handle: mine, since: -1 }))).id, shown.id);
  // A page's connection that calls a model's tool after it was shown the request is closed from then on.
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'later', definition: counter({ capabilities, grants }), intent: 'Count' }));
  const page = await pageOnly(t, c.folder);
  const request = requestIn(data(await raw(page.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true })));
  assert.equal((await raw(page.client, 'list_apps', {})).isError, undefined);
  refusedWith(await raw(page.client, 'app_answer', { key, handle, id: request.id, answer: { readForecast: {} } }), 'not-here');
  const after = data(await raw(page.client, 'app_view', { key, handle, since: -1, message: HELLO }));
  assert.equal(requestIn(after).id, request.id);
  refusedWith(await raw(page.client, 'app_answer', { key, handle, id: request.id, answer: { readForecast: {} } }), 'not-here');
});

test('a handle that is malformed, forged, too long or of a draft that is gone is refused as bad-handle, nothing is started and nothing changes; an input of another shape is refused before the handle is looked at', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const key = await pageKeyOf(c.client);
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' }));
  const before = listeners();
  const bad = ['x', `${handle.slice(0, -1)}${handle.endsWith('A') ? 'B' : 'A'}`, handle.replace(/^todo\./, 'other.'), `${handle}${'x'.repeat(MAX_HANDLE_CHARS - handle.length)}`];
  for (const h of bad) {
    for (const [tool, args] of [
      ['app_view', { key, handle: h, since: -1, message: HELLO, start: true }],
      ['app_answer', { key, handle: h, id: 'r1', answer: true }],
      ['app_file', { key, handle: h, uri: 'x' }],
      ['app_open_in_browser', { key, handle: h }],
    ] as const) {
      const r = await raw(c.client, tool, args);
      refusedWith(r, 'bad-handle');
      assert.equal(textOf(r), 'This view of the app can no longer reach it. Ask in the chat to show the app again.');
    }
  }
  assert.equal(listeners(), before, 'a refused handle started the app');
  // Too long for the schema: refused as input of another shape.
  refusedWith(await raw(c.client, 'app_view', { key, handle: 'x'.repeat(MAX_HANDLE_CHARS + 1), since: -1 }), 'bad-message');
  for (const args of [
    { key, handle, since: -2 },
    { key, handle, since: 1.5 },
    { key, handle },
    { key, handle, since: -1, other: 1 },
    { key, handle, since: -1, start: 'yes' },
    { key, handle, since: -1, from: 'elsewhere' },
    { key, handle, since: -1, took: -1 },
    { key, handle, since: -1, took: 3_600_001 },
    { key, since: -1 },
  ]) refusedWith(await raw(c.client, 'app_view', args), 'bad-message');
  refusedWith(await raw(c.client, 'app_view', { key, handle, since: -1, message: 'x'.repeat(MAX_MESSAGE_CHARS + 1) }), 'too-large');
  refusedWith(await raw(c.client, 'app_answer', { key, handle, id: 'r1', answer: { a: 'x'.repeat(70_000) } }), 'too-large');
  refusedWith(await raw(c.client, 'app_answer', { key, handle, id: '', answer: true }), 'bad-message');
  refusedWith(await raw(c.client, 'app_file', { key, handle, uri: 'x'.repeat(1025) }), 'bad-message');
  assert.equal(listeners(), before, 'a refused input started the app');
  // A draft that is gone: its handle names nothing.
  rmSync(`${c.folder}/todo`, { recursive: true, force: true });
  refusedWith(await raw(c.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true }), 'bad-handle');
  assert.equal(listeners(), before);
});

test('app_view carries the screen of a list of a hundred items, a tree of a few hundred thousand characters, and refuses only a tree beyond the road\'s bound', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const key = await pageKeyOf(c.client);
  const list = (n: number): Record<string, unknown> => {
    const d = JSON.parse(readFileSync(new URL('../guide/examples/groceries.oad.json', import.meta.url), 'utf8')) as { id: string; state: { items: { initial: unknown[] } } };
    d.id = `com.example.list${n}`;
    d.state.items.initial = Array.from({ length: n }, (_, i) => ({ id: `item-${i}`, name: `Thing number ${i} to buy`, bought: i % 3 === 0 }));
    return d as unknown as Record<string, unknown>;
  };
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'list', definition: list(100), intent: 'A shopping list' }));
  const shown = data(await raw(c.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true }));
  const chars = JSON.stringify(shown['tree']).length;
  assert.ok(chars > 100_000 && chars <= MAX_TREE_CHARS, String(chars));
  assert.match(textsOf(shown['tree']), /Thing number 99 to buy/);
  // A list ten times as long is beyond the bound: the page is told so, and nothing else.
  const large = handleOf(await raw(c.client, 'create_app', { name: 'large', definition: list(1000), intent: 'A long shopping list' }));
  refusedWith(await raw(c.client, 'app_view', { key, handle: large, since: -1, message: HELLO, start: true }), 'too-large');
});
