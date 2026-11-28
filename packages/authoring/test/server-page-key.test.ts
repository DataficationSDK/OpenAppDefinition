/**
 * The page key: given in the document the server serves for its screen and
 * nowhere else, asked for by every tool of the app's page before anything
 * else, refused exactly as a wrong handle is, and the same in every server
 * on one drafts folder. Every view of a running app says where the person
 * answers what the app asks them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { AppRoad, ViewAnswer } from '../src/app-road.ts';
import { openDrafts } from '../src/drafts.ts';
import { HANDLE_KEY_FILE, PageHandles } from '../src/page-handle.ts';
import { PAGE_KEY_SLOT, fallbackScreenHtml, screenResource } from '../src/screen-server.ts';
import { createAuthoringServer } from '../src/server.ts';
import { ANSWERS_IN_CHAT, MAX_PAGE_CALLS, NOT_HERE, PAGE_TOOL_NAMES, createPageTools } from '../src/server-page-tools.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { ADD_PERMISSION, AGENT, counter, tempRoot } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, connectedWith } from './server-helpers.ts';
import { HELLO, textsOf } from './server-owner-helpers.ts';
import { handleOf, keyIn, pageKeyOf, raw, servedPage, standInPage, textOf, todo } from './server-page-fixtures.ts';
import type { Raw } from './server-page-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;
const BAD_HANDLE = 'This view of the app can no longer reach it. Ask in the chat to show the app again.';

function listeners(): number {
  return process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length;
}

function refusedAsBadHandle(r: Raw, what: string): void {
  assert.equal(r.isError, true, what);
  assert.deepEqual(r.structuredContent, { oadApp: 1, refused: 'bad-handle', message: BAD_HANDLE }, what);
  assert.deepEqual(r.content, [{ type: 'text', text: BAD_HANDLE }], what);
  assert.equal(r._meta, undefined, what);
}

/** A connection of its own to a server of its own on `folder`. */
async function serverOn(t: { after(fn: () => Promise<void>): void }, folder: string, builder: ScreenBuilder = standInBuilder, log?: (line: string) => void): Promise<{ client: Client; served: Awaited<ReturnType<typeof createAuthoringServer>> }> {
  const served = await createAuthoringServer({ drafts: folder, screenBuilder: builder, host: { timeouts: { approvalMs: 20_000, closeMs: 2000 } }, ...(log === undefined ? {} : { log }) });
  const client = new Client({ name: 'page', version: '1' }, { capabilities: DRAWS_SCREENS });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), served.server.connect(b)]);
  t.after(async () => {
    await client.close().catch(() => {});
    await served.close();
  });
  return { client, served };
}

/** The arguments of each page tool for `handle`, as a page sends them, with `key`. */
function callsWith(key: unknown, handle: unknown): [string, Record<string, unknown>][] {
  const k = key === undefined ? {} : { key };
  return [
    ['app_view', { ...k, handle, since: -1, message: HELLO, start: true }],
    ['app_answer', { ...k, handle, id: 'r1', answer: true }],
    ['app_file', { ...k, handle, uri: 'x' }],
    ['app_open_in_browser', { ...k, handle }],
    ['app_document', { ...k, handle, from: 0 }],
  ];
}

test('the served page holds the key in its one place, under an address of its own; the key is the same in every server on the folder, another in another folder, and in nothing but the page', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const { uri, html } = await servedPage(c.client);
  const key = keyIn(html)!;
  assert.match(key ?? '', /^[A-Za-z0-9_-]{43}$/);
  // The page as it was built, with the key in the one place it had, and nothing else changed.
  assert.equal(html, STAND_IN.html.replace(PAGE_KEY_SLOT, `<meta name="oad-page-key" content="${key}">`));
  assert.equal(html.includes(PAGE_KEY_SLOT), false);
  // The address is not the one without a key, and every place that gives it gives this one.
  assert.notEqual(uri, screenResource(STAND_IN).uri);
  assert.equal(uri, screenResource(STAND_IN, key).uri);
  const listed = (await c.client.listTools()).tools.find((x) => x.name === 'create_app');
  assert.equal((listed?._meta as { ui?: { resourceUri?: unknown } }).ui?.resourceUri, uri);
  // Any address of the screen gets the page as it is now.
  const earlier = (await c.client.readResource({ uri: screenResource(STAND_IN).uri })).contents[0] as { text: string };
  assert.equal(earlier.text, html);
  // Another server on the folder serves the same key under the same address; another folder another key and address.
  const same = await serverOn(t, c.folder);
  assert.deepEqual(await servedPage(same.client), { uri, html });
  const { drafts: elsewhere } = tempRoot(t);
  const other = await serverOn(t, elsewhere);
  const theirs = await servedPage(other.client);
  assert.notEqual(keyIn(theirs.html), key);
  assert.notEqual(theirs.uri, uri);
  // A key file made again gives another key, and another address.
  unlinkSync(join(c.folder, HANDLE_KEY_FILE));
  const again = await servedPage(same.client);
  assert.notEqual(keyIn(again.html), key);
  assert.notEqual(again.uri, uri);
  assert.deepEqual(await servedPage(c.client), again);
  // Every message the server sent: only the answers to resources/read hold a key.
  const created = await raw(c.client, 'create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' });
  handleOf(created);
  for (const tool of ['list_apps', 'read_app', 'open_app', 'guide']) await raw(c.client, tool, tool === 'guide' || tool === 'list_apps' ? {} : { name: 'todo' });
  await c.client.listResources();
  const newKey = keyIn(again.html)!;
  for (const message of c.sent) {
    if (/"contents":\[/.test(message)) continue;
    for (const k of [key, newKey, 'oad-page-key']) assert.equal(message.includes(k), false, message.slice(0, 200));
  }
});

test('every page tool refuses a call without the key, with a wrong key, a key of another shape, a handle in its place or the two swapped, exactly as a wrong handle, on a connection that made no other call and on one that did; nothing is started', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const [capabilities, grants] = ADD_PERMISSION.map((op) => op.value);
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'weather', definition: counter({ capabilities, grants }), intent: 'Count' }));
  const key = await pageKeyOf(c.client);
  const { drafts: elsewhere } = tempRoot(t);
  const otherKey = (await new PageHandles(await openDrafts({ folder: elsewhere })).pageKey())!;
  const changed = `${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`;
  // A connection whose first calls are these, as after a restart; and the model's own connection.
  const fresh = await serverOn(t, c.folder);
  const before = listeners();
  const cases: [string, unknown, unknown][] = [
    ['no key', undefined, handle],
    ['the key of another folder', otherKey, handle],
    ['a key with one character changed', changed, handle],
    ['a key one character short', key.slice(0, -1), handle],
    ['a key one character long', `${key}A`, handle],
    ['a key with a character of another kind', `${key.slice(0, -1)}=`, handle],
    ['a key that is not text', 42, handle],
    ['an empty key', '', handle],
    ['the handle in the key\'s place', handle, handle],
    ['the key and the handle swapped', handle, key],
  ];
  for (const client of [fresh.client, c.client]) {
    for (const [what, k, h] of cases) {
      for (const [tool, args] of callsWith(k, h)) refusedAsBadHandle(await raw(client, tool, args), `${what}, ${tool}`);
    }
    // Arguments that are not an object at all are refused in the same words.
    refusedAsBadHandle((await client.callTool({ name: 'app_view' })) as Raw, 'no arguments');
  }
  assert.equal(listeners(), before, 'a call without the key started the app');
  // With the key, the page's own connection opens the app and is shown the request.
  const view = (await raw(fresh.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true })).structuredContent!;
  assert.equal(view['state'], 'running');
  assert.ok((view['host'] as { type?: string }[]).some((m) => m.type === 'request'));
  // A key of the right shape that names no key file of the folder is refused too.
  unlinkSync(join(c.folder, HANDLE_KEY_FILE));
  refusedAsBadHandle(await raw(fresh.client, 'app_view', { key, handle, since: -1 }), 'the key file is gone');
});

/** A drafts folder with a to-do draft, its handles, and a road that answers as `view` says. */
async function standIn(t: { after(fn: () => void): void }, view: (name: string) => Promise<ViewAnswer>) {
  const { drafts: folder } = tempRoot(t);
  const drafts = await openDrafts({ folder });
  assert.ok((await drafts.createDraft({ name: 'todo', definition: todo(), intent: 'Make it', by: AGENT })).ok);
  const handles = new PageHandles(drafts);
  const handle = (await handles.mint('todo'))!;
  const key = (await handles.pageKey())!;
  const answered: string[] = [];
  const road = {
    view: async (name: string) => view(name),
    answer: async (_name: string, id: unknown) => {
      answered.push(String(id));
      return { ok: true as const };
    },
    info: async () => ({ ok: true as const, value: null }),
    file: async () => ({ ok: false as const, code: 'bad-message' as const, message: 'none' }),
    upload: async () => ({ ok: false as const, code: 'bad-message' as const, message: 'none' }),
    browserAddress: async () => ({ ok: true as const, url: 'http://127.0.0.1:1/x/', started: false }),
    states: () => 0,
    close: async () => {},
  } as unknown as AppRoad;
  return { handles, handle, key, road, answered };
}

const RUNNING: ViewAnswer = { ok: true, state: 'running', epoch: 'e'.repeat(32), version: '1.0.0', current: true, host: [{ type: 'request', id: 'q1', kind: 'approve' }] };

test('the key is checked before a call takes a place among those under way: with every place taken, a call without the key is refused as a wrong handle, and one with it is told the app is busy', async (t) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const { handles, handle, key, road } = await standIn(t, async () => {
    await held;
    return RUNNING;
  });
  const tools = createPageTools({ road, handles });
  const waiting = Array.from({ length: MAX_PAGE_CALLS }, () => tools.call('app_view', { key, handle, since: -1 }));
  // Each of those is past its checks and waits in the road.
  await new Promise((r) => setTimeout(r, 200));
  const busy = await tools.call('app_view', { key, handle, since: -1 });
  assert.equal(busy.result.structuredContent?.['refused'], 'busy');
  const keyless = await tools.call('app_view', { handle, since: -1 });
  refusedAsBadHandle(keyless.result as Raw, 'without the key, with every place taken');
  assert.equal(keyless.app, undefined);
  release();
  for (const w of await Promise.all(waiting)) assert.equal(w.result.structuredContent?.['state'], 'running');
});

test('where the person answers: here on a connection that only made the page\'s calls, browser from the first view after a call of a model\'s tool, and browser on every connection with answers in the chat switched off; an app that is not open says nothing of it', async (t) => {
  assert.equal(ANSWERS_IN_CHAT, true);
  const { handles, handle, key, road, answered } = await standIn(t, async () => RUNNING);
  const tools = createPageTools({ road, handles });
  const first = (await tools.call('app_view', { key, handle, since: -1 })).result.structuredContent!;
  assert.equal(first['answers'], 'here');
  assert.deepEqual((await tools.call('app_answer', { key, handle, id: 'q1', answer: {} })).result.structuredContent, { oadApp: 1 });
  assert.deepEqual(answered, ['q1']);
  // A call of a model's tool on the connection.
  tools.closeAnswers();
  assert.equal((await tools.call('app_view', { key, handle, since: -1 })).result.structuredContent!['answers'], 'browser');
  const closed = (await tools.call('app_answer', { key, handle, id: 'q1', answer: {} })).result;
  assert.deepEqual(closed.structuredContent, { oadApp: 1, refused: 'not-here', message: NOT_HERE });
  // Switched off: no connection takes an answer, even for a request it was shown, and every view says so.
  const off = createPageTools({ road, handles, answersInChat: false });
  const shown = (await off.call('app_view', { key, handle, since: -1 })).result.structuredContent!;
  assert.equal(shown['answers'], 'browser');
  assert.ok((shown['host'] as { id?: string }[]).some((m) => m.id === 'q1'));
  const refusal = (await off.call('app_answer', { key, handle, id: 'q1', answer: {} })).result;
  assert.equal(refusal.isError, true);
  assert.deepEqual(refusal.structuredContent, { oadApp: 1, refused: 'not-here', message: NOT_HERE });
  assert.deepEqual(refusal.content, [{ type: 'text', text: 'Answer this in the app in your browser: press "Open in browser".' }]);
  assert.deepEqual(answered, ['q1']);
  // An app that is not open carries nothing new.
  const asleep = await standIn(t, async () => ({ ok: true, state: 'asleep' }));
  const view = (await createPageTools({ road: asleep.road, handles: asleep.handles }).call('app_view', { key: asleep.key, handle: asleep.handle, since: -1 })).result.structuredContent;
  assert.deepEqual(view, { oadApp: 1, state: 'asleep', newest: true });
});

test('through the real server: the page\'s own connection is told here, the first view after a model\'s call browser, and no result of a model\'s tool holds the member or the key', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const results: Raw[] = [];
  const created = await raw(c.client, 'create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' });
  results.push(created);
  const handle = handleOf(created);
  const page = await serverOn(t, c.folder);
  const key = await pageKeyOf(page.client);
  const hello = (await raw(page.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true })).structuredContent!;
  assert.equal(hello['answers'], 'here');
  assert.match(textsOf(hello['tree']), /Tasks: 0/);
  assert.equal((await raw(page.client, 'app_view', { key, handle, since: -1 })).structuredContent!['answers'], 'here');
  results.push(await raw(page.client, 'list_apps', {}));
  assert.equal((await raw(page.client, 'app_view', { key, handle, since: -1 })).structuredContent!['answers'], 'browser');
  for (const [tool, args] of [
    ['change_app', { name: 'todo', patch: [{ op: 'replace', path: '/meta/name', value: 'Tasks' }], intent: 'Rename' }],
    ['undo_change', { name: 'todo' }],
    ['open_app', { name: 'todo' }],
    ['read_app', { name: 'todo' }],
    ['look_at_app', { name: 'todo' }],
    ['list_apps', {}],
    ['guide', {}],
  ] as const) results.push(await raw(c.client, tool, args));
  for (const r of results) {
    const text = JSON.stringify(r);
    assert.equal(text.includes('"answers"'), false, text.slice(0, 200));
    assert.equal(text.includes(key), false, text.slice(0, 200));
  }
  assert.equal(PAGE_TOOL_NAMES.length, 5);
});

test('a built page with no place for the key, or two, is served as it was built under the address it has without a key, and one line says so once; the notice served when no page is built carries no key', async (t) => {
  const { drafts: folder } = tempRoot(t);
  for (const html of ['<!doctype html><title>no place</title><p>x', `<!doctype html><head>${PAGE_KEY_SLOT}${PAGE_KEY_SLOT}</head><p>x`]) {
    const page = { html, hash: `sha256-${Buffer.from(html).toString('base64url').padEnd(43, 'A').slice(0, 43)}` };
    const builder: ScreenBuilder = async () => page;
    const lines: string[] = [];
    for (let i = 0; i < 2; i++) {
      const s = await serverOn(t, folder, builder, (l) => lines.push(l));
      const served = await servedPage(s.client);
      assert.deepEqual(served, { uri: screenResource(page).uri, html });
      await servedPage(s.client);
    }
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.equal(lines[0], "The app's screen was built without exactly one place for the key that lets it reach the running app, so it is served as it was built: the chat shows a preview of the app on its sample data, which keeps nothing, and not the running app.");
  }
  const failing: ScreenBuilder = async () => {
    throw new Error('no page');
  };
  const notice = await serverOn(t, folder, failing, () => {});
  const served = await servedPage(notice.client);
  assert.equal(served.html, fallbackScreenHtml(undefined));
  assert.equal(served.html.includes('oad-page-key'), false);
});
