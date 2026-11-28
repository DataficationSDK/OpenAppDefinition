import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FileStore } from '@openappdefinition/providers';
import { ManualClock } from '@openappdefinition/runtime';
import type { Principal } from '@openappdefinition/runtime';
import { AgentFileRefs, DEFAULT_LIMITS, FileFolder, runApp } from '../src/index.ts';
import type { RunningApp, RunOptions } from '../src/index.ts';
import { UploadRefused, WaitingUploads, membersShare } from '../src/uploads.ts';
import { uploadBodies } from '../src/run.ts';
import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { refusalText, refusalWords } from '../src/browser/refusal.ts';
import { CORE, HeadlessPage, addressOf, byId, counterDefinition, eventually, logger, raw, tempDir, writeApp } from './helpers.ts';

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
  // As the host assembles it: the members' share is the store's own check.
  const store: FileStore = new FileStore({ maxFiles: 100, maxFilesPerInstance: 8, maxBytesPerInstance: 800, maxFilesPerPerson: 8, maxBytesPerPerson: 800, check: membersShare(() => store, 'ana') });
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
  assert.throws(() => uploads.add(file(6), app, 'ben'), (e: unknown) => e instanceof Error && /all the room it keeps for them/.test(e.message));
  assert.throws(() => uploads.checkShare('ben', app, 10), UploadRefused, 'the same rule, asked directly');
  assert.equal(store.list().length, 6, 'a refusal stores nothing');
  uploads.add(file(7), app, 'ana');
  uploads.add(file(8), app, 'ana');
  assert.equal(store.list().length, 8);
});

test("the owner can add a file when the members hold their whole share of the instance's bytes", async (t) => {
  const { uploads, app } = await smallStore(t);
  // Three quarters of 800 bytes: 600.
  uploads.take(uploads.add({ name: 'a.txt', mediaType: 'text/plain', bytes: new Uint8Array(590) }, app, 'ben').id);
  assert.throws(() => uploads.add({ name: 'b.txt', mediaType: 'text/plain', bytes: new Uint8Array(20) }, app, 'cy'), /all the room it keeps for them/);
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

/** The folder, with a camera and a way to save a note, for the room the owner keeps. */
function roomApp(): Record<string, unknown> {
  const def = folderApp() as { capabilities: Record<string, unknown>; grants: Record<string, unknown>; actions: Record<string, unknown>; surfaces: { visual: { views: { home: { body: { children: unknown[] } } } } } };
  def.capabilities['camera'] = { contract: 'core:media', description: 'Your camera.' };
  def.grants['myFiles'] = { capability: 'files', scopes: ['files.pick', 'files.save'], reason: 'To keep a file you choose, and to save a note.' };
  def.grants['photos'] = { capability: 'camera', scopes: ['media.camera'], reason: 'To take a photo.' };
  def.actions['snap'] = { description: 'Take a photo.', steps: [{ call: 'camera.capturePhoto', with: {}, as: 'photo' }] };
  def.actions['keep'] = { description: 'Save a note.', steps: [{ call: 'files.save', with: { name: 'note.txt', content: 'a note' }, as: 'saved' }] };
  def.surfaces.visual.views.home.body.children.push(
    { control: 'core:button', id: 'snap', props: { label: 'Snap' }, on: { press: { run: 'snap' } } },
    { control: 'core:button', id: 'keep', props: { label: 'Keep' }, on: { press: { run: 'keep' } } },
  );
  return def;
}

async function openAny(t: Parameters<typeof tempDir>[0], url: string): Promise<HeadlessPage> {
  const page = await HeadlessPage.open(url);
  t.after(() => page.close());
  await page.waitFor(() => page.open('approve').length > 0 || page.status?.['state'] === 'ready', 10_000, 'the sheet or the app');
  for (const req of page.open('approve')) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
    await page.answer(req['id'], answer);
  }
  await page.ready();
  return page;
}

/** Presses `id` and answers the person's step it asks for with `answer` (given the page), returning the action's result. */
async function pressAndAnswer(page: HeadlessPage, id: string, answer: () => Promise<unknown>): Promise<unknown> {
  const pressed = page.session!.event(byId(page.tree(), id).key, 'press', {});
  const req = await page.nextRequest('interaction');
  assert.equal(await page.answer(req['id'], await answer()), 204);
  return pressed;
}

test('the room kept for the owner holds for files a member gives through a file input, a capture and a save; the owner still adds one', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, roomApp());
  const people = [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }, { id: 'cy', name: 'Cy' }];
  const running = await start(t, { definition, data: join(dir, 'data'), people });
  const ana = await openAny(t, addressOf(running, 'ana'));
  const ben = await openAny(t, addressOf(running, 'ben'));
  const cy = await openAny(t, addressOf(running, 'cy'));
  const MiB = 1024 * 1024;
  const photo = async (page: HeadlessPage, size: number): Promise<Ref> => {
    const r = await page.post('upload', JSON.stringify({ name: 'photo.png', mediaType: 'image/png', data: Buffer.alloc(size, 9).toString('base64') }));
    assert.equal(r.status, 200, r.body);
    return JSON.parse(r.body) as Ref;
  };
  // Ben fills 30 MiB of the members' 48 MiB through the file input, and Cy the other 18 MiB through captures.
  for (let i = 0; i < 3; i++) await attach(ben, [await upload(ben, `big${i}.txt`, 'b'.repeat(10 * MiB))]);
  for (const size of [10 * MiB, 8 * MiB]) assert.deepEqual(await pressAndAnswer(cy, 'snap', async () => ({ done: true, file: await photo(cy, size) })), { ok: true });

  const words = /all the room it keeps for them/;
  const more = await post(ben, 'one.txt', Buffer.from('x'));
  assert.equal(more.status, 400);
  assert.match(more.body, words, 'a further upload through the file input is refused in words');
  const shot = await cy.post('upload', JSON.stringify({ name: 'photo.png', mediaType: 'image/png', data: Buffer.from('x').toString('base64') }));
  assert.equal(shot.status, 400);
  assert.match(shot.body, words, 'a further capture is refused in words');
  const saved = (await pressAndAnswer(cy, 'keep', async () => ({ done: true }))) as { ok: boolean; error?: { message: string } };
  assert.equal(saved.ok, false, 'a note the app saves for a member is refused');
  assert.match(String(saved.error?.message), words);

  // The owner still adds a file each way.
  await attach(ana, [await upload(ana, 'mine.txt', 'x')]);
  assert.deepEqual(await pressAndAnswer(ana, 'keep', async () => ({ done: true })), { ok: true });
  assert.deepEqual(await pressAndAnswer(ana, 'snap', async () => ({ done: true, file: await photo(ana, 1) })), { ok: true });
});

test('a step whose file the host refused fails with the host\'s words; a step the person cancels is still a cancel', async (t) => {
  const dir = tempDir(t);
  const definition = writeApp(dir, folderApp());
  const running = await start(t, { definition, data: join(dir, 'data') });
  const page = await openPage(t, running.url);
  // The person cancels: nothing is said.
  assert.deepEqual(await pressAndAnswer(page, 'choose', async () => ({ done: false })), { ok: true });
  // Eight files wait, so the one chosen in the step is refused, and the page gives up on the step.
  for (let i = 0; i < 8; i++) await upload(page, `w${i}.txt`);
  const result = (await pressAndAnswer(page, 'choose', async () => {
    const r = await post(page, 'step.txt', Buffer.from('s'));
    assert.equal(r.status, 400);
    return { done: false };
  })) as { ok: boolean; error?: { message?: string } };
  assert.equal(result.ok, false);
  assert.match(String(result.error?.message), /files you chose earlier were not used yet \(8 waiting\)/);
  // A refusal belongs to the step it happened in: the next cancel is a cancel again.
  assert.deepEqual(await pressAndAnswer(page, 'choose', async () => ({ done: false })), { ok: true });
});

test('the page keeps the host\'s words for a refused upload as text, and says only "not available" otherwise', () => {
  const words = 'The file could not be added: files you chose earlier were not used yet (8 waiting).';
  assert.equal(refusalText(400, words), words);
  assert.equal(refusalText(400, 'The file <b onclick="x()">could</b>\u0007 not\u202e be added'), 'The file <b onclick="x()">could</b> not be added', 'markup stays text; control and direction characters go');
  assert.equal(refusalText(400, 'x'.repeat(5000)).length, 600);
  assert.equal(refusalText(404, words), 'not available');
  assert.equal(refusalText(500, 'The request failed.'), 'not available');
  for (const status of [411, 413, 503]) assert.equal(refusalText(status, words), words, `the words of a ${status}`);
  // The words alone, which the page hands the file input as the failure's `words`; none for an answer without them.
  assert.equal(refusalWords(400, words), words);
  assert.equal(refusalWords(500, 'The request failed.'), undefined);
  assert.equal(refusalWords(400, ' '), undefined);
  assert.equal(refusalText(400, '  \u0000 '), 'not available');
});

/** What an upload costs the host in body bytes gathered and thrown away, while `act` runs. */
async function bodyCost<T>(act: () => Promise<T>): Promise<{ result: T; gathered: number; discarded: number }> {
  const before = { ...uploadBodies };
  const result = await act();
  return { result, gathered: uploadBodies.gathered - before.gathered, discarded: uploadBodies.discarded - before.discarded };
}

test("a refused upload's body is never gathered or decoded: it is thrown away as it arrives, and the refusal's words reach the page as text", async (t) => {
  const dir = tempDir(t);
  const people = [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }];
  // Before the owner has set the app up, a member's address is not open.
  const unset = await start(t, { definition: writeApp(dir, counterDefinition(), 'counter'), data: join(dir, 'unset'), people });
  const early = await HeadlessPage.open(addressOf(unset, 'ben'));
  t.after(() => early.close());
  await early.state(['waiting']);
  const notOpen = await bodyCost(() => post(early, 'a.txt', Buffer.alloc(1000)));
  assert.deepEqual([notOpen.result.status, refusalText(notOpen.result.status, notOpen.result.body), notOpen.gathered], [503, 'The app is not open here.', 0]);
  assert.ok(notOpen.discarded > 1000, 'its body was read and thrown away');
  const running = await start(t, { definition: writeApp(dir, folderApp()), data: join(dir, 'data'), people, limits: { uploadBytes: 256 * 1024, waitingUploadBytes: 64 * 1024 } });
  const page = await openPage(t, running.url);
  const port = page.port;
  const path = `${page.url.pathname}upload`;
  const json = { 'content-type': 'application/json' };
  // Without a length (sent in chunks).
  const chunked = await bodyCost(() => raw(port, { method: 'POST', path, headers: { ...json, 'transfer-encoding': 'chunked' }, body: JSON.stringify({ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }) }));
  assert.equal(chunked.result.status, 411);
  assert.equal(refusalText(411, chunked.result.body), 'The file could not be added: it was sent without its length. Choose it again.');
  assert.equal(chunked.gathered, 0);
  // A length above what an upload may be.
  const large = await bodyCost(() => post(page, 'big.txt', Buffer.alloc(300 * 1024)));
  assert.equal(large.result.status, 413);
  assert.equal(refusalText(413, large.result.body), 'The file could not be added: it is larger than this app accepts.');
  assert.equal(large.gathered, 0);
  assert.ok(large.discarded <= 256 * 1024 + 65536, 'no more is read than an upload may be');
  // A length that alone proves the file cannot fit in what Ana may still have waiting.
  const tooMuch = await bodyCost(() => post(page, 'wide.txt', Buffer.alloc(100 * 1024)));
  assert.equal(tooMuch.result.status, 400);
  assert.equal(refusalText(400, tooMuch.result.body), 'The file could not be added: the file is larger than the files chosen here may be together while they wait to be used.');
  assert.equal(tooMuch.gathered, 0);
  assert.ok(tooMuch.discarded > 100 * 1024);
  // As many uploads waiting as she may: the next is refused from its headers alone.
  for (let i = 0; i < 8; i++) await upload(page, `w${i}.txt`);
  const ninth = await bodyCost(() => post(page, 'ninth.txt', Buffer.alloc(2000)));
  assert.equal(ninth.result.status, 400);
  assert.match(refusalText(400, ninth.result.body), /^The file could not be added: files you chose earlier were not used yet \(8 waiting\)/);
  assert.equal(ninth.gathered, 0);
  // An upload that is accepted is gathered.
  const ben = await openPage(t, addressOf(running, 'ben'));
  const accepted = await bodyCost(() => post(ben, 'ok.txt', Buffer.from('fine')));
  assert.equal(accepted.result.status, 200);
  assert.ok(accepted.gathered > 0 && accepted.discarded === 0);
  // A body whose name takes more than the room left beside the content is refused after it is read.
  const named = await post(ben, 'n'.repeat(20 * 1024), Buffer.from('x'));
  assert.equal(named.status, 400);
  assert.equal(refusalText(400, named.body), 'The file could not be added: its name or media type is too long.');
});

test('a body far larger than an upload may be is refused with the refusal\'s words, not a broken connection, though the rest of it is never read', async (t) => {
  const dir = tempDir(t);
  const running = await start(t, { definition: writeApp(dir, folderApp()), data: join(dir, 'data'), limits: { uploadBytes: 256 * 1024 } });
  const page = await openPage(t, running.url);
  for (let i = 0; i < 5; i++) {
    const huge = await bodyCost(() => post(page, `huge-${i}.txt`, Buffer.alloc(6 * 1024 * 1024)));
    assert.equal(huge.result.status, 413, `try ${i + 1}`);
    assert.equal(refusalText(413, huge.result.body), 'The file could not be added: it is larger than this app accepts.');
    assert.equal(huge.gathered, 0);
    assert.ok(huge.discarded <= 256 * 1024 + 65536, 'no more is read than an upload may be');
  }
});

test('at most two uploads are under way at one address and a bounded number across the members; one more is refused in words that say to wait, and accepted once one ends', async (t) => {
  assert.deepEqual([DEFAULT_LIMITS.uploadsPerAddress, DEFAULT_LIMITS.uploads], [2, 4]);
  const dir = tempDir(t);
  const people = [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }, { id: 'cy', name: 'Cy' }];
  const running = await start(t, { definition: writeApp(dir, folderApp()), data: join(dir, 'data'), people, limits: { uploads: 3 } });
  const ana = await openPage(t, running.url);
  const ben = await openPage(t, addressOf(running, 'ben'));
  const cy = await openPage(t, addressOf(running, 'cy'));
  const port = ana.port;
  const sockets: Socket[] = [];
  t.after(() => sockets.forEach((s) => s.destroy()));
  // An upload whose body is still arriving.
  const hold = (page: HeadlessPage): Socket => {
    const s = connect({ host: '127.0.0.1', port }, () => s.write(`POST ${page.url.pathname}upload HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"name":"a`));
    s.on('error', () => {});
    sockets.push(s);
    return s;
  };
  const wait = 'The file could not be added: other files are still being sent. Wait for them to finish, then choose this file again.';
  const benFirst = hold(ben);
  hold(ben);
  await eventually(() => post(ben, 'probe.txt', Buffer.from('p')), (r) => r.status === 503, "two of Ben's uploads to be under way");
  const third = await bodyCost(() => post(ben, 'third.txt', Buffer.alloc(5000)));
  assert.equal(third.result.status, 503);
  assert.equal(refusalText(503, third.result.body), wait);
  assert.equal(third.gathered, 0);
  assert.ok(third.discarded > 5000);
  // The members hold three together: Cy's next waits too, and the owner's does not.
  hold(cy);
  const cyNext = await eventually(() => post(cy, 'c.txt', Buffer.from('c')), (r) => r.status === 503, 'the members to hold every upload they may');
  assert.equal(refusalText(503, cyNext.body), wait);
  assert.equal((await post(ana, 'owner.txt', Buffer.from('o'))).status, 200);
  // When one of Ben's ends, his next is accepted.
  benFirst.destroy();
  assert.equal((await eventually(() => post(ben, 'later.txt', Buffer.from('l')), (r) => r.status !== 503, "a place at Ben's address")).status, 200);
});

test("a step's answer may name only an upload that still waits: a file the instance keeps makes it a cancel and stays, and an ordinary answer still works", async (t) => {
  const dir = tempDir(t);
  const running = await start(t, { definition: writeApp(dir, folderApp()), data: join(dir, 'data'), people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }] });
  const ana = await openPage(t, running.url);
  const ben = await openPage(t, addressOf(running, 'ben'));
  // Ben's file, kept by the instance in his state through the file input.
  const kept = await upload(ben, 'receipt.txt');
  await attach(ben, [kept]);
  await ben.treeWhere((tree) => String(byId(tree, 'line').props['value']) === 'docs 1');
  /** Presses "Choose", allowing what Ben is asked at the call, and answers the step. */
  const choose = async (answer: () => Promise<unknown>): Promise<unknown> => {
    const pressed = ben.session!.event(byId(ben.tree(), 'choose').key, 'press', {});
    await ben.waitFor(() => ben.open('interaction').length > 0 || ben.open('approve').length > 0, 10_000, 'the step or what it needs');
    for (const req of ben.open('approve')) await ben.answer(req['id'], { myFiles: {} });
    const req = await ben.nextRequest('interaction');
    assert.equal(await ben.answer(req['id'], await answer()), 204);
    return pressed;
  };
  // A hand-made answer that names the kept file: the step is cancelled, and the file is still there.
  assert.deepEqual(await choose(async () => ({ done: true, files: [kept] })), { ok: true });
  assert.equal(await fetched(ana, kept.uri), 200, 'the kept file is still served');
  assert.equal(await fetched(ben, kept.uri), 200);
  // The app's own step set its documents to what was chosen: nothing, as for any cancel.
  await ben.treeWhere((tree) => String(byId(tree, 'line').props['value']) === 'docs 0');
  // Another person's waiting upload is refused the same way.
  const anas = await upload(ana, 'mine.txt');
  assert.deepEqual(await choose(async () => ({ done: true, files: [anas] })), { ok: true });
  assert.equal(await fetched(ana, anas.uri), 200, "Ana's upload still waits");
  // The ordinary case: a fresh upload is copied by the provider, and the upload itself is gone.
  let fresh: Ref | undefined;
  assert.deepEqual(
    await choose(async () => {
      fresh = await upload(ben, 'fresh.txt');
      return { done: true, files: [fresh] };
    }),
    { ok: true },
  );
  await ben.treeWhere((tree) => String(byId(tree, 'line').props['value']) === 'docs 1');
  assert.equal(await fetched(ben, fresh!.uri), 404, 'the upload is gone once the provider has its copy');
  assert.equal(await fetched(ben, kept.uri), 200);
});
