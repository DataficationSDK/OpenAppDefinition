/**
 * Two real processes of the tools on one drafts folder over standard input
 * and output, as a chat product runs them: one answers the model, the other
 * the page. The page's handle made in the first is checked in the second,
 * which starts the app; a change made in the first reaches the app in the
 * second, and open_app in the first gives the address of the app the second
 * runs. The page key the page's document holds is the same in both, and a
 * page that found it in the document one served is let in by the other. No
 * text either writes in the whole session holds a handle, outside the two
 * places of a result that carry it, or the page key, outside the page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { CALLS_FILE } from '../src/server-journal.ts';
import { HANDLE_META_KEY } from '../src/server-screen.ts';
import { here, tempRoot } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, addressIn, statusAt } from './server-helpers.ts';
import { HELLO, eventually, nodesOf, press, textsOf } from './server-owner-helpers.ts';
import { keyIn, stateOnDisk, todo } from './server-page-fixtures.ts';

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };

interface Tools {
  call(tool: string, args?: Record<string, unknown>): Promise<Result>;
  list(): Promise<{ name: string; _meta?: Record<string, unknown> }[]>;
  /** The screen's address as `resources/list` gives it, and the document `resources/read` serves there. */
  page(): Promise<{ uri: string; html: string }>;
  lines: string[];
  stderr(): string;
  end(): Promise<number | null>;
}

/** A server of the tools in a child process on `drafts`, initialized by a client that draws screens. */
async function tools(t: { after(fn: () => void): void }, drafts: string): Promise<Tools> {
  const child = spawn(process.execPath, [join(here, 'server-page-child.ts'), drafts], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  const killer = setTimeout(() => child.kill('SIGKILL'), 600_000);
  t.after(() => {
    clearTimeout(killer);
    child.kill('SIGKILL');
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const lines: string[] = [];
  let buffer = '';
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  child.stdout.setEncoding('utf8').on('data', (d: string) => {
    buffer += d;
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      lines.push(line);
      const m = JSON.parse(line) as Record<string, unknown>;
      if (typeof m['id'] === 'number') waiting.get(m['id'])?.(m);
    }
  });
  child.stdin.on('error', () => {});
  let n = 1;
  const send = (method: string, params: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = n++;
      const timer = setTimeout(() => reject(new Error(`no answer to ${method} in time; standard error: ${stderr.slice(-2000)}`)), 90_000);
      waiting.set(id, (m) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(m);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  await send('initialize', { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: DRAWS_SCREENS, clientInfo: { name: 'chat-test', version: '1' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  return {
    call: async (tool, args = {}) => (await send('tools/call', { name: tool, arguments: args }))['result'] as Result,
    list: async () => ((await send('tools/list', {}))['result'] as { tools: { name: string; _meta?: Record<string, unknown> }[] }).tools,
    page: async () => {
      const listed = (await send('resources/list', {}))['result'] as { resources: { uri: string }[] };
      const uri = listed.resources[0]!.uri;
      const read = (await send('resources/read', { uri }))['result'] as { contents: { text: string }[] };
      return { uri, html: read.contents[0]!.text };
    },
    lines,
    stderr: () => stderr,
    end: () => {
      child.stdin.end();
      return exited;
    },
  };
}

function textOf(r: Result): string {
  return r.content.map((c) => c.text).join('\n');
}

function handleIn(r: Result): string {
  const h = r._meta?.[HANDLE_META_KEY];
  assert.equal(typeof h, 'string', JSON.stringify(r).slice(0, 300));
  assert.equal(r.structuredContent?.['handle'], h);
  return h as string;
}

/** Every file under `folder`, with its text. */
function filesUnder(folder: string): [string, string][] {
  const out: [string, string][] = [];
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const s = statSync(path);
    if (s.isDirectory()) out.push(...filesUnder(path));
    else if (s.isFile() && s.size < 4 * 1024 * 1024) out.push([path, readFileSync(path, 'latin1')]);
  }
  return out;
}

/** A line of the protocol with the two places that carry a handle, and the page's document that carries the key, taken out. */
function withoutHandles(line: string): string {
  const m = JSON.parse(line) as { result?: { _meta?: Record<string, unknown>; structuredContent?: Record<string, unknown>; contents?: { text?: string }[] } };
  if (m.result?._meta !== undefined) delete m.result._meta[HANDLE_META_KEY];
  if (m.result?.structuredContent !== undefined) delete m.result.structuredContent['handle'];
  for (const c of m.result?.contents ?? []) delete c.text;
  return JSON.stringify(m);
}

/** The screen's address a tool of the model gives in `tools/list`. */
function listedUri(listed: { name: string; _meta?: Record<string, unknown> }[]): unknown {
  return (listed.find((x) => x.name === 'create_app')?._meta?.['ui'] as { resourceUri?: unknown } | undefined)?.resourceUri;
}

test('the model\'s process makes the handle, the page\'s process starts the app with it, a change in the first reaches the app in the second, open_app in the first gives its address, and no text of the session holds a handle', async (t) => {
  const { drafts } = tempRoot(t);
  const m = await tools(t, drafts);
  const u = await tools(t, drafts);
  const mList = await m.list();
  const uList = await u.list();
  assert.ok(mList.some((x) => x.name === 'app_view'));
  assert.ok(uList.some((x) => x.name === 'app_view'));
  const created = await m.call('create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' });
  assert.equal(created.isError, undefined, textOf(created));
  const minted = [handleIn(created)];
  const first = minted[0]!;

  // The page finds its key in the document the model's process served, and the page's process lets it in with it.
  const mPage = await m.page();
  const uPage = await u.page();
  const key = keyIn(mPage.html)!;
  assert.match(key ?? '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(keyIn(uPage.html), key);
  assert.equal(uPage.uri, mPage.uri);
  assert.equal(listedUri(mList), mPage.uri);
  assert.equal(listedUri(uList), mPage.uri);
  // Without the key, the handle alone does nothing.
  assert.equal((await u.call('app_view', { handle: first, since: -1, message: HELLO, start: true })).structuredContent?.['refused'], 'bad-handle');
  const hello = (await u.call('app_view', { key, handle: first, since: -1, message: HELLO, start: true, from: 'meta' })).structuredContent!;
  assert.equal(hello['state'], 'running', JSON.stringify(hello));
  // The page's process never carried a call of a model's tool: the person answers here.
  assert.equal(hello['answers'], 'here');
  assert.equal(hello['started'], true);
  assert.match(textsOf(hello['tree']), /Tasks: 0/);
  const pressed = (await u.call('app_view', { key, handle: first, since: hello['revision'], message: press(hello['tree'], 'Add a task', 1), took: 20 })).structuredContent!;
  assert.match(textsOf(pressed['tree']), /Tasks: 1/);
  await eventually(() => stateOnDisk(drafts, 'todo').includes('Buy milk'), 'the task to be on disk', 10_000);
  const idle = (await u.call('app_view', { key, handle: first, since: pressed['revision'], took: 5 })).structuredContent!;
  assert.equal(idle['tree'], undefined);

  // The change is made in the model's process; the app runs in the page's.
  const changed = await m.call('change_app', { name: 'todo', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/1/props/label', value: 'New task' }], intent: 'Say new task' });
  assert.equal(changed.isError, undefined, textOf(changed));
  assert.equal(changed.structuredContent?.['oadScreen'], 1);
  assert.ok('definition' in changed.structuredContent!, 'a change of an app another process runs carries the app');
  assert.doesNotMatch(textOf(changed), /another copy|server|process|thread|port/);
  minted.push(handleIn(changed));
  let now = idle;
  await eventually(async () => {
    now = (await u.call('app_view', { key, handle: minted[1]!, since: -1 })).structuredContent!;
    return now['epoch'] !== hello['epoch'];
  }, 'the app in the page\'s process to run the change');
  assert.ok(nodesOf(now['tree']).some((n) => n['props']?.['label'] === 'New task'));
  assert.match(textsOf(now['tree']), /Tasks: 1/);
  assert.equal(now['newest'], true);

  // open_app in the model's process gives the address of the app the page's process runs.
  const opened = await m.call('open_app', { name: 'todo' });
  assert.equal(opened.isError, undefined, textOf(opened));
  minted.push(handleIn(opened));
  const url = addressIn(textOf(opened));
  const browser = (await u.call('app_open_in_browser', { key, handle: minted[2]! })).structuredContent!;
  assert.equal(browser['address'], url);
  assert.equal(await statusAt(url), 200);
  assert.match(textOf(opened), /^"todo" runs at /);

  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
  // Every text the two wrote: the protocol outside the two places of a handle, their own lines, the record of calls, and every file in the drafts folder.
  const texts: [string, string][] = [
    ...m.lines.map((l, i): [string, string] => [`model's process, line ${i}`, withoutHandles(l)]),
    ...u.lines.map((l, i): [string, string] => [`page's process, line ${i}`, withoutHandles(l)]),
    ["model's process, its own lines", m.stderr()],
    ["page's process, its own lines", u.stderr()],
    ...filesUnder(drafts),
  ];
  assert.ok(texts.some(([where]) => where.endsWith(CALLS_FILE)));
  for (const handle of minted) for (const [where, text] of texts) assert.equal(text.includes(handle), false, `a handle is in ${where}`);
  // Nor the page key, the value the served page holds, anywhere but in that page.
  for (const [where, text] of texts) assert.equal(text.includes(key), false, `the page key is in ${where}`);
  // The record holds the page's calls as the page's, and its idle poll as one line.
  const record = readFileSync(join(drafts, CALLS_FILE), 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.ok(record.some((l) => l['via'] === 'page' && l['from'] === 'meta'));
  assert.ok(record.some((l) => l['event'] === 'idle' && l['app'] === 'todo'));
});

test('a server whose page holds a link to the app another server runs ends when its input ends, at once, and the app runs on', async (t) => {
  const { drafts } = tempRoot(t);
  const m = await tools(t, drafts);
  const u = await tools(t, drafts);
  const handle = handleIn(await m.call('create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' }));
  const key = keyIn((await u.page()).html);
  const started = (await u.call('app_view', { key, handle, since: -1, message: HELLO, start: true })).structuredContent!;
  assert.equal(started['started'], true);
  // The model's server opens a link of its own to the app, as its page would.
  const linked = (await m.call('app_view', { key, handle, since: -1, message: HELLO })).structuredContent!;
  assert.equal(linked['state'], 'running', JSON.stringify(linked));
  assert.equal(linked['answers'], 'browser');
  assert.equal(linked['epoch'], started['epoch']);
  const at = Date.now();
  assert.equal(await m.end(), 0);
  const took = Date.now() - at;
  // About a tenth of a second on a quiet machine; the bound only catches a link that holds the process.
  assert.ok(took < 10_000, `ended ${took} ms after its input ended`);
  assert.equal((await u.call('app_view', { key, handle, since: -1 })).structuredContent!['state'], 'running');
  assert.equal(await u.end(), 0);
});
