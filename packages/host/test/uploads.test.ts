import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FileStore } from '@openappdefinition/providers';
import { ManualClock } from '@openappdefinition/runtime';
import type { Principal } from '@openappdefinition/runtime';
import { AgentFileRefs, FileFolder, runApp } from '../src/index.ts';
import type { RunningApp, RunOptions } from '../src/index.ts';
import { UploadRefused, WaitingUploads } from '../src/uploads.ts';
import { CORE, HeadlessPage, addressOf, byId, logger, raw, tempDir, writeApp } from './helpers.ts';

const APP_ID = 'com.example.folder';

/** An app that keeps the files a person gives it: through a file input into their state, or through choosing one. */
function folderApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: APP_ID,
    version: '1.0.0',
    meta: { name: 'Folder', description: 'Keeps the files you give it.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { files: { contract: 'core:files', description: 'Your files.' } },
    grants: { myFiles: { capability: 'files', scopes: ['files.pick'], reason: 'To keep a file you choose.' } },
    state: { docs: { type: 'core:FileRef[]', initial: [], scope: 'user', description: 'My documents.' } },
    actions: {
      attach: { description: 'Keep my documents.', input: { files: { type: 'core:FileRef[]', description: 'All of them.' } }, steps: [{ set: 'state.docs', to: '=input.files' }] },
      choose: { description: 'Choose a document.', steps: [{ call: 'files.pick', with: {}, as: 'files' }, { set: 'state.docs', to: '=files' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Folder',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'line', props: { value: '=`docs ${size(state.docs)}`' } },
                { control: 'core:fileInput', id: 'docs', props: { label: 'Docs', multiple: true, value: '=state.docs' }, on: { change: { run: 'attach', with: { files: '=event.value' } } } },
                { control: 'core:button', id: 'choose', props: { label: 'Choose' }, on: { press: { run: 'choose' } } },
              ],
            },
          },
        },
      },
    },
  };
}

interface Ref {
  id: string;
  uri: string;
  name: string;
}

async function openPage(t: Parameters<typeof tempDir>[0], url: string): Promise<HeadlessPage> {
  const page = await HeadlessPage.open(url);
  t.after(() => page.close());
  await page.waitFor(() => page.open('approve').length > 0 || page.status?.['state'] === 'ready', 10_000, 'the sheet or the app');
  for (const req of page.open('approve')) await page.answer(req['id'], { myFiles: {} });
  await page.ready();
  return page;
}

async function start(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions> & { definition: string; data: string }): Promise<RunningApp> {
  const running = await runApp({ ...options, timeouts: { pageGraceMs: 0, ...options.timeouts } });
  t.after(() => running.close());
  return running;
}

async function post(page: HeadlessPage, name: string, bytes: Buffer): Promise<{ status: number; body: string }> {
  return page.post('upload', JSON.stringify({ name, mediaType: 'text/plain', data: bytes.toString('base64') }));
}

async function upload(page: HeadlessPage, name: string, text = name): Promise<Ref> {
  const r = await post(page, name, Buffer.from(text));
  assert.equal(r.status, 200, r.body);
  return JSON.parse(r.body) as Ref;
}

/** Takes uploads the way a page's file input does: the person's own input to an action that keeps them. */
async function attach(page: HeadlessPage, refs: Ref[]): Promise<void> {
  assert.deepEqual(await page.session!.event(byId(page.tree(), 'docs').key, 'change', { value: refs }), { ok: true });
}

async function fetched(page: HeadlessPage, uri: string): Promise<number> {
  return (await raw(page.port, { path: `${page.url.pathname}files/${encodeURIComponent(uri)}` })).status;
}

function index(data: string): { id: string; uri: string; name: string; waiting?: true }[] {
  return (JSON.parse(readFileSync(join(data, 'apps', APP_ID, 'files', 'index.json'), 'utf8')) as { files: { id: string; uri: string; name: string; waiting?: true }[] }).files;
}

test('an upload nothing takes is removed after the time a step may take; one taken by an input or a step is kept, also across a restart', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, folderApp());
  const data = join(dir, 'data');
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const { lines, log } = logger();
  const first = await start(t, { definition, data, clock, log, timeouts: { interactionMs: 60_000 } });
  const page = await openPage(t, first.url);

  const unused = await upload(page, 'unused.txt');
  const input = await upload(page, 'input.txt');
  await attach(page, [input]);
  // A step: the person chooses a file, and the app keeps the copy the provider made of it.
  const pressed = page.session!.event(byId(page.tree(), 'choose').key, 'press', {});
  const req = await page.nextRequest('interaction');
  const chosen = await upload(page, 'step.txt');
  assert.equal(await page.answer(req['id'], { done: true, files: [chosen] }), 204);
  assert.deepEqual(await pressed, { ok: true });

  clock.advance(59_999);
  assert.equal(await fetched(page, unused.uri), 200, 'still waiting');
  clock.advance(1);
  assert.equal(await fetched(page, unused.uri), 404, 'nothing took it in time');
  assert.equal(lines.filter((l) => l === 'a file chosen earlier was not used in time and was removed').length, 1, lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('unused.txt') || l.includes(unused.uri)), 'the log names no file');
  assert.equal(await fetched(page, input.uri), 200, 'taken by an input');

  const left = await upload(page, 'left.txt');
  await first.close();
  const kept = index(data);
  assert.deepEqual(kept.map((f) => [f.name, f.waiting === true]).sort(), [['input.txt', false], ['left.txt', true], ['step.txt', false]]);
  const copy = kept.find((f) => f.name === 'step.txt')!;
  assert.notEqual(copy.id, chosen.id, "the app keeps the provider's copy; the upload itself is gone");
  const blobs = (): string[] => readdirSync(join(data, 'apps', APP_ID, 'files')).filter((n) => n.endsWith('.bin'));
  assert.equal(blobs().length, 3);

  lines.length = 0;
  const second = await start(t, { definition, data, clock: new ManualClock('2026-11-13T10:00:00Z'), log });
  const again = await openPage(t, second.url);
  assert.equal(await fetched(again, left.uri), 404, 'a waiting upload does not survive a stop');
  assert.equal(await fetched(again, input.uri), 200);
  assert.equal(await fetched(again, copy.uri), 200);
  assert.ok(lines.includes('1 file chosen before the app last stopped and never used was removed'), lines.join('\n'));
  await second.close();
  assert.deepEqual(index(data).map((f) => f.name).sort(), ['input.txt', 'step.txt']);
  assert.equal(blobs().length, 2);
});

test('a person has at most eight uploads waiting; the ninth is refused until one is taken, and other people are not affected', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, folderApp());
  const running = await start(t, { definition, data: join(dir, 'data'), people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }] });
  const ana = await openPage(t, addressOf(running, 'ana'));
  const ben = await openPage(t, addressOf(running, 'ben'));
  const refs: Ref[] = [];
  for (let i = 0; i < 8; i++) refs.push(await upload(ana, `f${i}.txt`));
  const ninth = await post(ana, 'f8.txt', Buffer.from('nine'));
  assert.equal(ninth.status, 400);
  assert.match(ninth.body, /files you chose earlier were not used yet \(8 waiting\)/);
  await upload(ben, 'ben.txt');
  await attach(ana, [refs[0]!]);
  await upload(ana, 'f8.txt');
});

test('two members cannot use up the instance: their uploads wait within bounds and the owner can add a file, also after a restart', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, folderApp());
  const data = join(dir, 'data');
  const people = [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }, { id: 'cy', name: 'Cy' }];
  const ten = Buffer.alloc(10 * 1024 * 1024, 65);
  const two = Buffer.alloc(2 * 1024 * 1024, 66);
  const eight = Buffer.alloc(8 * 1024 * 1024, 7);
  const first = await start(t, { definition, data, people });
  const ana = await openPage(t, addressOf(first, 'ana'));
  const statuses: string[] = [];
  for (const who of ['ben', 'cy']) {
    const p = await openPage(t, addressOf(first, who));
    // Three files of 10 MiB and one of 2 MiB each, with nothing asking for a file.
    for (const [i, bytes] of [ten, ten, ten, two].entries()) statuses.push(`${who}#${i}:${(await post(p, `big${i}.txt`, bytes)).status}`);
    // Five of 8 MiB each.
    for (let i = 0; i < 5; i++) statuses.push(`${who}+${i}:${(await post(p, `junk${i}.bin`, eight)).status}`);
  }
  assert.deepEqual(statuses, ['ben#0:200', 'ben#1:400', 'ben#2:400', 'ben#3:200', 'ben+0:400', 'ben+1:400', 'ben+2:400', 'ben+3:400', 'ben+4:400', 'cy#0:200', 'cy#1:400', 'cy#2:400', 'cy#3:200', 'cy+0:400', 'cy+1:400', 'cy+2:400', 'cy+3:400', 'cy+4:400']);
  await upload(ana, 'tiny.txt', 'x');
  await first.close();

  const second = await start(t, { definition, data, people });
  const owner = await openPage(t, addressOf(second, 'ana'));
  await upload(owner, 'tiny.txt', 'x');
  await second.close();
  let onDisk = 0;
  for (const n of readdirSync(join(data, 'apps', APP_ID, 'files'))) if (n.endsWith('.bin')) onDisk += statSync(join(data, 'apps', APP_ID, 'files', n)).size;
  assert.equal(onDisk, 1, "what the members left waiting was removed at the start; only the owner's last byte waits");
});

/** A file store with a small budget, its folder and the waiting uploads, as the host assembles them. */
async function smallStore(t: Parameters<typeof tempDir>[0]): Promise<{ store: FileStore; uploads: WaitingUploads; clock: ManualClock; app: { id: string; instance: string } }> {
  const folder = await FileFolder.open(tempDir(t), () => {});
  const store = new FileStore({ maxFiles: 100, maxFilesPerInstance: 8, maxBytesPerInstance: 800, maxFilesPerPerson: 8, maxBytesPerPerson: 800 });
  folder.attach(store, () => {});
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const uploads = new WaitingUploads({ store, folder, clock, owner: 'ana', timeoutMs: 1000, log: () => {} });
  return { store, uploads, clock, app: { id: 'com.example.a', instance: 'i-1' } };
}

test("the owner can add a file when the members hold their whole share of the instance's files", async (t) => {
  const { store, uploads, app } = await smallStore(t);
  const file = (n: number, size = 10) => ({ name: `f${n}.txt`, mediaType: 'text/plain', bytes: new Uint8Array(size) });
  // The members' share is three quarters of 8 files: 6.
  for (let i = 0; i < 6; i++) uploads.take(uploads.add(file(i), app, i % 2 === 0 ? 'ben' : 'cy').id);
  assert.throws(() => uploads.add(file(6), app, 'ben'), (e: unknown) => e instanceof UploadRefused && /all the room it keeps for them/.test(e.message));
  assert.equal(store.list().length, 6, 'a refusal stores nothing');
  uploads.add(file(7), app, 'ana');
  uploads.add(file(8), app, 'ana');
  assert.equal(store.list().length, 8);
});

test("the owner can add a file when the members hold their whole share of the instance's bytes", async (t) => {
  const { uploads, app } = await smallStore(t);
  // Three quarters of 800 bytes: 600.
  uploads.take(uploads.add({ name: 'a.txt', mediaType: 'text/plain', bytes: new Uint8Array(590) }, app, 'ben').id);
  assert.throws(() => uploads.add({ name: 'b.txt', mediaType: 'text/plain', bytes: new Uint8Array(20) }, app, 'cy'), UploadRefused);
  uploads.add({ name: 'c.txt', mediaType: 'text/plain', bytes: new Uint8Array(200) }, app, 'ana');
});

test("an upload offered in an input by its person's agent is taken; one of another person is not", async (t) => {
  const { store, uploads, clock, app } = await smallStore(t);
  const ana: Principal = { id: 'ana', kind: 'person', roles: [], onBehalfOf: null };
  const agent: Principal = { id: 'helper', kind: 'agent', roles: [], onBehalfOf: ana };
  const refs = new AgentFileRefs(store, uploads);
  const mine = uploads.add({ name: 'a.txt', mediaType: 'text/plain', bytes: new Uint8Array([97]) }, app, 'ana');
  const bens = uploads.add({ name: 'b.txt', mediaType: 'text/plain', bytes: new Uint8Array([98]) }, app, 'ben');
  refs.give({ app, agent }, mine);
  refs.give({ app, agent }, bens);
  assert.equal(refs.accepts({ uri: mine.uri!, id: mine.id }, agent, app), true);
  assert.equal(refs.accepts({ uri: bens.uri!, id: bens.id }, agent, app), true, "the instance's file, given to the agent");
  assert.equal(uploads.count('ana'), 0, "Ana's upload, offered for her, is taken");
  assert.equal(uploads.count('ben'), 1, "Ben's upload offered by Ana's agent is not Ben's own input");
  clock.advance(1000);
  assert.ok(store.lookup(mine, app) !== undefined);
  assert.equal(store.lookup(bens, app), undefined, 'nothing of his took it');
});
