/**
 * `app_document`, the page's tool that reads a draft's definition file for
 * the person to save: the file exactly as stored, in parts small enough for
 * any chat product, with the same version, digest and length in each part;
 * refused for a file over the bound, without the key or the right handle,
 * and when every place among the page's calls is taken. And `can`, what the
 * page says the chat product declared, written into the record of calls.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppRoad, ViewAnswer } from '../src/app-road.ts';
import { MAX_DOCUMENT_BYTES, openDrafts } from '../src/drafts.ts';
import { PageHandles } from '../src/page-handle.ts';
import { MAX_SCREEN_CONTENT_CHARS } from '../src/server-screen.ts';
import { CALLS_FILE } from '../src/server-journal.ts';
import { HOST_ABILITIES, MAX_DOCUMENT_PART_CHARS, MAX_PAGE_CALLS, createPageTools } from '../src/server-page-tools.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { AGENT, tempRoot } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, connectedWith } from './server-helpers.ts';
import { HELLO } from './server-owner-helpers.ts';
import { handleOf, pageKeyOf, raw, standInPage, todo } from './server-page-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;
const BAD_HANDLE = 'This view of the app can no longer reach it. Ask in the chat to show the app again.';
const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

function listeners(): number {
  return process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length;
}

/** A drafts folder with a to-do draft, its handle and key, and the page's tools over a road that `view` answers. */
async function standIn(t: { after(fn: () => void): void }, view: () => Promise<ViewAnswer> = async () => ({ ok: true, state: 'asleep' })) {
  const { drafts: folder } = tempRoot(t);
  const drafts = await openDrafts({ folder });
  assert.ok((await drafts.createDraft({ name: 'todo', definition: todo(), intent: 'Make it', by: AGENT })).ok);
  const handles = new PageHandles(drafts);
  const handle = (await handles.mint('todo'))!;
  const key = (await handles.pageKey())!;
  const road = { view: async () => view(), states: () => 0, close: async () => {} } as unknown as AppRoad;
  const tools = createPageTools({ road, handles, documents: (name) => drafts.documentFile(name) });
  return { folder, drafts, handle, key, tools, file: join(folder, 'todo', 'app.oad.json') };
}

/** Every part of the file from 0, as the page asks for them; each answer's data as it came. */
async function allParts(call: (from: number) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>[]> {
  const parts: Record<string, unknown>[] = [];
  let from = 0;
  for (let i = 0; i < 200; i++) {
    const sc = await call(from);
    parts.push(sc);
    from += (sc['text'] as string).length;
    if (sc['more'] !== true) break;
  }
  return parts;
}

test('the file comes exactly as stored, in parts that are each well within what a chat product carries, each with the same name, version, digest and length', async (t) => {
  const s = await standIn(t);
  // A definition with a long description, written by hand with characters JSON escapes and characters of two halves.
  const definition = { ...todo(), meta: { name: 'To do', description: `${'A "quoted" line\\ with a tab\t and 😀 '.repeat(4000)}${'\\"'.repeat(30000)}end` } };
  const text = `${JSON.stringify(definition, null, 2)}\n`;
  writeFileSync(s.file, text);
  const parts = await allParts(async (from) => (await s.tools.call('app_document', { key: s.key, handle: s.handle, from })).result.structuredContent!);
  assert.ok(parts.length > 3, `${parts.length} parts`);
  for (const p of parts) {
    assert.deepEqual(Object.keys(p), ['oadApp', 'name', 'version', 'digest', 'total', 'from', 'text', 'more']);
    assert.equal(p['name'], 'todo.oad.json');
    assert.equal(p['version'], '1.0.0');
    assert.equal(p['digest'], sha(readFileSync(s.file)));
    assert.equal(p['total'], text.length);
    const size = JSON.stringify(p).length;
    assert.ok(size <= MAX_DOCUMENT_PART_CHARS && size * 2 < MAX_SCREEN_CONTENT_CHARS, `a part of ${size} characters as JSON`);
    // No part ends between the two halves of a character.
    const last = (p['text'] as string).charCodeAt((p['text'] as string).length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff));
  }
  assert.equal(parts.map((p) => p['text']).join(''), text);
  // `from` is 0 when it is left out, and a place past the end is refused.
  assert.equal((await s.tools.call('app_document', { key: s.key, handle: s.handle })).result.structuredContent!['from'], 0);
  assert.equal((await s.tools.call('app_document', { key: s.key, handle: s.handle, from: text.length + 1 })).result.isError, true);
});

test('a file changed between two parts gives the next part with its new digest, version and length, so the page can tell; nothing is written and nothing is started', async (t) => {
  const s = await standIn(t);
  const before = readFileSync(s.file, 'utf8');
  const first = (await s.tools.call('app_document', { key: s.key, handle: s.handle, from: 0 })).result.structuredContent!;
  const changed = before.replace('"1.0.0"', '"1.0.1"');
  writeFileSync(s.file, changed);
  const next = (await s.tools.call('app_document', { key: s.key, handle: s.handle, from: 0 })).result.structuredContent!;
  assert.notEqual(next['digest'], first['digest']);
  assert.equal(next['version'], '1.0.1');
  assert.equal(next['digest'], sha(changed));
  assert.equal(readFileSync(s.file, 'utf8'), changed, 'the tool wrote nothing');
});

test('a file that starts with a byte order mark comes with the mark, so the text is the file exactly and its bytes match the digest', async (t) => {
  const s = await standIn(t);
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), readFileSync(s.file)]);
  writeFileSync(s.file, bytes);
  const parts = await allParts(async (from) => (await s.tools.call('app_document', { key: s.key, handle: s.handle, from })).result.structuredContent!);
  const text = parts.map((p) => p['text']).join('');
  assert.equal(text.charCodeAt(0), 0xfeff);
  assert.equal(parts[0]!['total'], text.length);
  assert.equal(parts[0]!['version'], '1.0.0');
  // What the page works out from the text it was given is the digest the tool gave.
  assert.equal(sha(Buffer.from(text, 'utf8')), parts[0]!['digest']);
  assert.equal(parts[0]!['digest'], sha(bytes));
});

test('a file larger than the bound is refused with a code, and so is a draft that is gone; neither says anything of the file', async (t) => {
  const s = await standIn(t);
  // The bound of a definition file: room for the app and for the copies it carries.
  writeFileSync(s.file, `{"oad":"0.2","pad":"${'x'.repeat(2 * MAX_DOCUMENT_BYTES)}"}`);
  const large = (await s.tools.call('app_document', { key: s.key, handle: s.handle })).result;
  assert.equal(large.isError, true);
  assert.equal(large.structuredContent!['refused'], 'too-large');
  assert.doesNotMatch(JSON.stringify(large), /xxxx/);
  writeFileSync(s.file, `${JSON.stringify(todo(), null, 2)}\n`);
  assert.equal((await s.tools.call('app_document', { key: s.key, handle: s.handle })).result.isError, undefined);
});

test('without the key or with a handle that is not right, app_document is refused as every page tool is; with every place taken it is told the app is busy', async (t) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const s = await standIn(t, async () => {
    await held;
    return { ok: true, state: 'asleep' };
  });
  for (const args of [{ handle: s.handle }, { key: `${s.key.slice(0, -1)}A` === s.key ? `${s.key.slice(0, -1)}B` : `${s.key.slice(0, -1)}A`, handle: s.handle }, { key: s.key, handle: 'forged' }, { key: s.key, handle: s.handle, from: -1 }, { key: s.key, handle: s.handle, from: 1.5 }, { key: s.key, handle: s.handle, extra: true }]) {
    const r = (await s.tools.call('app_document', args)).result;
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.equal(JSON.stringify(r).includes('"oad"'), false, 'nothing of the file');
  }
  assert.deepEqual((await s.tools.call('app_document', { key: s.key, handle: 'forged' })).result.structuredContent, { oadApp: 1, refused: 'bad-handle', message: BAD_HANDLE });
  const waiting = Array.from({ length: MAX_PAGE_CALLS }, () => s.tools.call('app_view', { key: s.key, handle: s.handle, since: -1 }));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await s.tools.call('app_document', { key: s.key, handle: s.handle })).result.structuredContent!['refused'], 'busy');
  release();
  await Promise.all(waiting);
  assert.equal((await s.tools.call('app_document', { key: s.key, handle: s.handle })).result.isError, undefined);
});

test('through the server: app_document reads the file and starts nothing, and the first app_view\'s can is written into the record of calls with that call\'s line, and nothing outside the list is taken', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, recordCalls: true });
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' }));
  const key = await pageKeyOf(c.client);
  const before = listeners();
  const parts = await allParts(async (from) => (await raw(c.client, 'app_document', { key, handle, from })).structuredContent!);
  assert.equal(parts.map((p) => p['text']).join(''), readFileSync(join(c.folder, 'todo', 'app.oad.json'), 'utf8'));
  assert.equal(listeners(), before, 'reading the file started the app');
  const can = ['open-links', 'tool-calls', 'download-file', 'display-inline'];
  assert.ok(can.every((a) => (HOST_ABILITIES as readonly string[]).includes(a)));
  assert.equal((await raw(c.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true, can })).structuredContent!['state'], 'running');
  for (const bad of [['read-files'], ['tool-calls', 'tool-calls'], 'tool-calls', [...HOST_ABILITIES, 'open-links']]) {
    const r = await raw(c.client, 'app_view', { key, handle, since: -1, can: bad });
    assert.equal(r.isError, true, JSON.stringify(bad));
  }
  await c.served.close();
  const lines = readFileSync(join(c.folder, CALLS_FILE), 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const views = lines.filter((l) => l['via'] === 'page' && l['tool'] === 'app_view');
  assert.deepEqual(views[0]!['can'], can);
  assert.ok(views.slice(1).every((l) => l['can'] === undefined && l['refused'] === 'bad-message'));
  const docs = lines.filter((l) => l['via'] === 'page' && l['tool'] === 'app_document');
  assert.equal(docs.length, parts.length);
  assert.ok(docs.every((l) => l['ok'] === true && l['app'] === 'todo'));
  assert.equal(readFileSync(join(c.folder, CALLS_FILE), 'utf8').includes('"oad"'), false, 'the record holds nothing of the file');
});
