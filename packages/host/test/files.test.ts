import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { FileStore } from '@openappdefinition/providers';
import type { Principal } from '@openappdefinition/runtime';
import { AgentFileRefs, HostError, openAppData, runApp } from '../src/index.ts';
import type { RunningApp } from '../src/index.ts';
import { HeadlessPage, byId, counterDefinition, examplePath, raw, tempDir, writeApp } from './helpers.ts';

const POSIX = process.platform !== 'win32';
const APP_ID = 'com.example.hostcounter';

async function started(t: Parameters<typeof tempDir>[0], definition: string, data: string, lines: string[] = []): Promise<{ running: RunningApp; page: HeadlessPage }> {
  const running = await runApp({ definition, data, log: (l) => lines.push(l), timeouts: { pageGraceMs: 0 } });
  t.after(() => running.close());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  await page.waitFor(() => page.status?.['state'] === 'ready' || page.open('approve').length > 0, 10_000);
  const req = page.open('approve')[0];
  if (req !== undefined) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { name: string; part: string[] }[]) answer[[...r.part, r.name].join('.')] = {};
    await page.answer(req['id'], answer);
  }
  await page.ready();
  return { running, page };
}

async function upload(page: HeadlessPage, name: string, mediaType: string, bytes: Buffer): Promise<{ id: string; uri: string; name: string }> {
  const r = await page.post('upload', JSON.stringify({ name, mediaType, data: bytes.toString('base64') }));
  assert.equal(r.status, 200, r.body);
  return JSON.parse(r.body) as { id: string; uri: string; name: string };
}

async function fetchFile(running: RunningApp, uri: string): Promise<{ status: number; body: string }> {
  const url = new URL(running.url);
  return raw(Number(url.port), { path: `${url.pathname}files/${encodeURIComponent(uri)}` });
}

function filesDir(data: string): string {
  return join(data, 'apps', APP_ID, 'files');
}

/** The counter with a file input whose files the person keeps in their state. */
function keepingDefinition(): Record<string, unknown> {
  const def = counterDefinition();
  (def['state'] as Record<string, unknown>)['docs'] = { type: 'core:FileRef[]', initial: [], scope: 'user', description: 'My documents.' };
  (def['actions'] as Record<string, unknown>)['attach'] = { description: 'Keep my documents.', input: { files: { type: 'core:FileRef[]', description: 'All of them.' } }, steps: [{ set: 'state.docs', to: '=input.files' }] };
  const home = (def['surfaces'] as { visual: { views: { home: { body: { children: unknown[] } } } } }).visual.views.home;
  home.body.children.push({ control: 'core:fileInput', id: 'docs', props: { label: 'Docs', multiple: true, value: '=state.docs' }, on: { change: { run: 'attach', with: { files: '=event.value' } } } });
  return def;
}

/** The person keeps uploaded files in their state, which takes them: they are kept from then on. */
async function keep(page: HeadlessPage, refs: { id: string; uri: string; name: string }[]): Promise<void> {
  assert.deepEqual(await page.session!.event(byId(page.tree(), 'docs').key, 'change', { value: refs }), { ok: true });
}

test('a file given to the app is kept in its data folder and opens after a restart', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, keepingDefinition());
  const data = join(dir, 'data');
  const first = await started(t, definition, data);
  const ref = await upload(first.page, 'my receipt (1).png', 'image/png', Buffer.from('not really a png'));
  await keep(first.page, [ref]);
  assert.match(ref.id, /^[A-Za-z0-9_-]{22,}$/, 'an id of at least 128 random bits');
  assert.match(ref.uri, /^oad-file:[A-Za-z0-9_-]{22,}$/);
  await first.running.close();

  // On disk: content named by a digest of the id, never by the file's own name.
  const names = readdirSync(filesDir(data)).sort();
  assert.equal(names.length, 2);
  assert.equal(names[1], 'index.json');
  assert.match(names[0]!, /^[0-9a-f]{64}\.bin$/);
  assert.equal(readFileSync(join(filesDir(data), names[0]!), 'utf8'), 'not really a png');
  if (POSIX) {
    assert.equal(statSync(filesDir(data)).mode & 0o777, 0o700);
    for (const n of names) assert.equal(statSync(join(filesDir(data), n)).mode & 0o777, 0o600, n);
  }

  const second = await started(t, definition, data);
  const back = await fetchFile(second.running, ref.uri);
  assert.equal(back.status, 200);
  assert.equal(back.body, 'not really a png');
});

test('a kept file whose content changed is not restored, content nobody names is removed, and a damaged list fails the load', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, keepingDefinition());
  const data = join(dir, 'data');
  const first = await started(t, definition, data);
  const kept = await upload(first.page, 'kept.txt', 'text/plain', Buffer.from('kept'));
  const changed = await upload(first.page, 'changed.txt', 'text/plain', Buffer.from('changed'));
  await keep(first.page, [kept, changed]);
  await first.running.close();
  const index = JSON.parse(readFileSync(join(filesDir(data), 'index.json'), 'utf8')) as { files: { id: string; sha256: string }[] };
  const { createHash } = await import('node:crypto');
  const blob = (id: string): string => join(filesDir(data), `${createHash('sha256').update(id).digest('hex')}.bin`);
  writeFileSync(blob(changed.id), 'CHANGED');
  const orphan = join(filesDir(data), `${'a'.repeat(64)}.bin`);
  writeFileSync(orphan, 'left by a crash');
  assert.equal(index.files.length, 2);

  const lines: string[] = [];
  const second = await started(t, definition, data, lines);
  assert.equal((await fetchFile(second.running, kept.uri)).status, 200);
  assert.equal((await fetchFile(second.running, changed.uri)).status, 404, 'a reference to it reads as no file');
  assert.ok(lines.some((l) => /1 kept file could not be read back/.test(l)), lines.join('\n'));
  assert.equal(readdirSync(filesDir(data)).includes(`${'a'.repeat(64)}.bin`), false);
  await second.running.close();

  writeFileSync(join(filesDir(data), 'index.json'), '{"format":"oad-host-files","version":1,"files":[{"id":');
  const err = await openAppData(data, APP_ID).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.data');
  assert.match(err.message, /kept files .* is damaged/);
});

test('an agent may pass only file references it was given on that instance', () => {
  const store = new FileStore();
  const app = { id: 'com.example.a', instance: 'i-1' };
  const twin = { id: 'com.example.a', instance: 'i-2' };
  const person: Principal = { id: 'p', kind: 'person', roles: [], onBehalfOf: null };
  const agent: Principal = { id: 'helper', kind: 'agent', roles: [], onBehalfOf: person };
  const other: Principal = { id: 'other', kind: 'agent', roles: [], onBehalfOf: person };
  const refs = new AgentFileRefs(store);
  const mine = store.add({ name: 'a.txt', mediaType: 'text/plain', bytes: 'a' }, app);
  const elsewhere = store.add({ name: 'b.txt', mediaType: 'text/plain', bytes: 'b' }, { id: 'com.example.b', instance: 'i-2' });
  assert.equal(refs.accepts({ uri: mine.uri!, id: mine.id }, agent, app), false, 'not given yet');
  assert.equal(refs.accepts({ uri: mine.uri!, id: mine.id }, person, app), true, 'a person: any file of the instance');
  assert.equal(refs.give({ app, agent }, elsewhere), false, "another instance's file is never given");
  assert.equal(refs.give({ app, agent: person }, mine), false, 'only agents are tracked');
  assert.equal(refs.give({ app, agent }, { uri: mine.uri, id: mine.id }), true);
  assert.equal(refs.accepts({ uri: mine.uri!, id: mine.id }, agent, app), true);
  assert.equal(refs.accepts({ uri: mine.uri! }, agent, app), true);
  assert.equal(refs.accepts({ uri: mine.uri!, id: 'forged' }, agent, app), false, 'a forged id on a real uri');
  assert.equal(refs.accepts({ uri: mine.uri!, id: mine.id }, other, app), false, 'given to one agent is not given to another');
  assert.equal(refs.accepts({ uri: mine.uri!, id: mine.id }, agent, twin), false, 'given on one instance is not given on another of the same app');
  assert.equal(refs.accepts({ uri: elsewhere.uri!, id: elsewhere.id }, agent, app), false);
  assert.equal(refs.accepts({ uri: 'oad-file:guess' }, agent, app), false);
  assert.equal(refs.accepts({ uri: mine.uri! }, agent, undefined as never), false, 'no instance named, nothing accepted');
});

test('expense-agent: a forged file reference is refused, a file handed over or read back is accepted', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: examplePath('expense-agent'), data: join(dir, 'data'), agent: true, timeouts: { approvalMs: 200 } });
  t.after(() => running.close());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  await page.waitFor(() => page.open('approve').length > 0 || page.status?.['state'] === 'ready', 10_000, 'the sheet or the app');
  for (const req of page.open('approve')) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
    await page.answer(req['id'], answer);
  }
  assert.deepEqual(await running.ready, { ok: true });
  await page.ready();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
  t.after(() => client.close());
  const tools = (await client.listTools()).tools.map((x) => x.name);
  assert.ok(tools.includes('host_add_file'), 'fileExpenses takes a file, so the agent may hand one over');

  const text = (r: unknown): string => ((r as { content: { text: string }[] }).content[0]?.text ?? '');
  const receipt = (reference: string, file?: unknown): Record<string, unknown> => ({ reference, merchant: 'Cafe', date: '2026-11-02', amount: 12, currency: 'USD', category: 'meals', ...(file === undefined ? {} : { receipt: file }) });
  const forged = { id: 'someone-elses-file', name: 'receipt.png', mediaType: 'image/png', uri: 'oad-file:someone-elses-file' };
  const refused = await client.callTool({ name: 'fileExpenses', arguments: { receipts: [receipt('forged', forged)] } });
  assert.equal(refused.isError, true);
  assert.equal((JSON.parse(text(refused)) as { code: string }).code, 'action.invalidInput');

  // A file the page holds is the instance's, but this agent was never given it.
  const pageFile = await upload(page, 'scan.png', 'image/png', Buffer.from('scan'));
  const notGiven = await client.callTool({ name: 'fileExpenses', arguments: { receipts: [receipt('page', { ...pageFile, mediaType: 'image/png' })] } });
  assert.equal((JSON.parse(text(notGiven)) as { code: string }).code, 'action.invalidInput');

  const added = await client.callTool({ name: 'host_add_file', arguments: { name: 'receipt.png', mediaType: 'image/png', data: Buffer.from('a receipt').toString('base64') } });
  assert.equal(added.isError, undefined, text(added));
  const ref = JSON.parse(text(added)) as { id: string; uri: string; name: string; mediaType: string; size: number };
  assert.equal(ref.size, 9);
  const filed = await client.callTool({ name: 'fileExpenses', arguments: { receipts: [receipt('handed', ref)] } });
  assert.equal(filed.isError, undefined, text(filed));
  assert.equal((await fetchFile(running, ref.uri)).body, 'a receipt', 'the page can show it');
});
