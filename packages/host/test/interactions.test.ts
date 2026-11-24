import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FileStore } from '@openappdefinition/providers';
import type { InteractionRequest } from '@openappdefinition/providers';
import { HostRequests, pageInteractions, runApp } from '../src/index.ts';
import type { RunningApp } from '../src/index.ts';
import { CORE, HeadlessPage, addressOf, byId, raw, tempDir, writeApp } from './helpers.ts';

/** An app that asks its person to choose a file and to save one. */
function filesApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.papers',
    version: '1.0.0',
    meta: { name: 'Papers', description: 'Keeps a file you choose, and saves a note.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { files: { contract: 'core:files', description: 'Your files.' } },
    grants: { myFiles: { capability: 'files', scopes: ['files.pick', 'files.save', 'files.read'], reason: 'To keep a file you choose and save a note.' } },
    state: {
      picked: { type: 'integer', initial: -1, scope: 'user', description: 'How many files were chosen last.' },
      text: { type: 'string', initial: '', scope: 'user', description: 'What the chosen file says.' },
      saved: { type: 'string', initial: '', scope: 'user', description: 'The name the note was saved under.' },
    },
    actions: {
      choose: {
        description: 'Choose a file.',
        steps: [
          { call: 'files.pick', with: {}, as: 'files' },
          { set: 'state.picked', to: '=size(files)' },
          { if: 'size(files) > 0', then: [{ call: 'files.read', with: { file: '=files[0]' }, as: 'body' }, { set: 'state.text', to: '=body' }] },
        ],
      },
      save: { description: 'Save a note.', steps: [{ call: 'files.save', with: { name: 'note.txt', content: 'hello, world' }, as: 'ref' }, { set: 'state.saved', to: '=ref == null ? "cancelled" : ref.name' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Papers',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', id: 'status', props: { value: '=`picked ${state.picked} text ${state.text} saved ${state.saved}`' } },
                { control: 'core:button', id: 'choose', props: { label: 'Choose' }, on: { press: { run: 'choose' } } },
                { control: 'core:button', id: 'save', props: { label: 'Save' }, on: { press: { run: 'save' } } },
              ],
            },
          },
        },
      },
    },
  };
}

async function start(t: Parameters<typeof tempDir>[0]): Promise<{ running: RunningApp; ana: HeadlessPage; ben: HeadlessPage }> {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, filesApp()), data: join(dir, 'data'), people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }] });
  t.after(() => running.close());
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => ana.close());
  await ana.waitFor(() => ana.open('approve').length > 0 || ana.status?.['state'] === 'ready', 10_000, 'the sheet or the app');
  for (const req of ana.open('approve')) await ana.answer(req['id'], { myFiles: {} });
  await ana.ready();
  const ben = await HeadlessPage.open(addressOf(running, 'ben'));
  t.after(() => ben.close());
  await ben.ready();
  return { running, ana, ben };
}

function status(p: HeadlessPage): string {
  return String(byId(p.tree(), 'status').props['value']);
}

async function upload(p: HeadlessPage, name: string, text: string): Promise<{ id: string; uri: string }> {
  const r = await p.post('upload', JSON.stringify({ name, mediaType: 'text/plain', data: Buffer.from(text).toString('base64') }));
  assert.equal(r.status, 200, r.body);
  return JSON.parse(r.body) as { id: string; uri: string };
}

test("choosing a file is the person's own step on their page: through the upload path, answered only by them", async (t) => {
  const { ana, ben } = await start(t);
  const pressed = ana.session!.event(byId(ana.tree(), 'choose').key, 'press', {});
  const req = await ana.nextRequest('interaction');
  const sent = req['request'] as { interaction: { kind: string }; person: { id: string }; app: { name?: string } };
  assert.equal(sent.interaction.kind, 'pickFiles');
  assert.equal(sent.person.id, 'ana');
  assert.equal(ben.open().length, 0, "another person's page is never asked");
  // Ben cannot answer Ana's step, with his own upload or hers.
  const bens = await upload(ben, 'b.txt', 'from ben');
  assert.equal(await ben.answer(req['id'], { done: true, files: [bens] }), 409);
  const anas = await upload(ana, 'a.txt', 'from ana');
  assert.equal(await ana.answer(req['id'], { done: true, files: [anas] }), 204);
  assert.deepEqual(await pressed, { ok: true });
  await ana.treeWhere(() => status(ana) === 'picked 1 text from ana saved ');
  // The upload served its purpose: the app holds its own copy, and the upload is gone.
  const port = ana.port;
  assert.equal((await raw(port, { path: `${ana.url.pathname}files/${encodeURIComponent(anas.uri)}` })).status, 404);
  assert.equal(status(ben), 'picked -1 text  saved ', "Ben's values are his own");
});

test("a file another person handed over, or one never uploaded, is no answer: the step counts as cancelled", async (t) => {
  const { ana, ben } = await start(t);
  const bens = await upload(ben, 'b.txt', 'from ben');
  const pressed = ana.session!.event(byId(ana.tree(), 'choose').key, 'press', {});
  const req = await ana.nextRequest('interaction');
  assert.equal(await ana.answer(req['id'], { done: true, files: [bens] }), 204);
  assert.deepEqual(await pressed, { ok: true });
  await ana.treeWhere(() => status(ana).startsWith('picked 0 '));
  const again = ana.session!.event(byId(ana.tree(), 'choose').key, 'press', {});
  const req2 = await ana.nextRequest('interaction');
  assert.equal(await ana.answer(req2['id'], { done: true, files: [{ uri: 'oad-file:guess', id: 'guess' }] }), 204);
  assert.deepEqual(await again, { ok: true });
  await ana.treeWhere(() => status(ana).startsWith('picked 0 '));
  const third = ana.session!.event(byId(ana.tree(), 'choose').key, 'press', {});
  const req3 = await ana.nextRequest('interaction');
  assert.equal(await ana.answer(req3['id'], { done: 'yes' }), 204);
  assert.deepEqual(await third, { ok: true });
});

test('a file to save goes to the page with its bytes, and the name the person chose comes back', async (t) => {
  const { ana } = await start(t);
  const pressed = ana.session!.event(byId(ana.tree(), 'save').key, 'press', {});
  const req = await ana.nextRequest('interaction');
  const sent = (req['request'] as { interaction: { kind: string; name: string; data: string; size: number } }).interaction;
  assert.equal(sent.kind, 'saveFile');
  assert.equal(sent.name, 'note.txt');
  assert.equal(Buffer.from(sent.data, 'base64').toString('utf8'), 'hello, world');
  assert.equal(sent.size, 12);
  assert.equal(await ana.answer(req['id'], { done: true, name: 'mine.txt' }), 204);
  assert.deepEqual(await pressed, { ok: true });
  await ana.treeWhere(() => status(ana).endsWith('saved mine.txt'));
});

test('with no page of the person the step fails as unavailable, and the requests waiting per person are bounded', async () => {
  const store = new FileStore();
  const pages = new Map<string, number>([['ana', 1]]);
  const sent: string[] = [];
  const requests = new HostRequests({ maxPending: 2, connected: (p) => pages.get(p) ?? 0, send: (p) => sent.push(p), log: () => {} });
  const host = pageInteractions({ requests, files: () => store, waiting: () => false, timeoutMs: 60_000, log: () => {} });
  const request = (person: string): InteractionRequest =>
    ({ interaction: { kind: 'pickFiles', accept: ['any'], multiple: false }, app: { id: 'com.example.a', instance: 'i' }, alias: 'files', part: [], person: { id: person, name: person }, agent: null, principal: { id: person, kind: 'person', roles: [], onBehalfOf: null }, signal: undefined }) as InteractionRequest;
  await assert.rejects(Promise.resolve(host.ask(request('ben'))), (e: Error & { code?: string }) => e.code === 'capability.unavailable');
  const controller = new AbortController();
  const first = host.ask({ ...request('ana'), signal: controller.signal });
  const second = host.ask(request('ana'));
  assert.deepEqual(await host.ask(request('ana')), { done: false }, 'a third waiting for one person is refused');
  assert.equal(sent.filter((p) => p === 'ana').length, 2);
  controller.abort();
  assert.deepEqual(await first, { done: false });
  requests.close();
  assert.deepEqual(await second, { done: false });
});

test("refusing everything that waits for one person ends their requests as refused and leaves everyone else's", async () => {
  const sent: Record<string, unknown>[] = [];
  const requests = new HostRequests({ maxPending: 4, connected: () => 1, send: (_p, m) => sent.push(m), log: () => {} });
  const ask = (person: string): Promise<string> => requests.ask(person, 'interaction', {}, { timeoutMs: 60_000, refusal: 'refused', validate: () => 'answered' });
  const ben1 = ask('ben');
  const ben2 = ask('ben');
  const ana = ask('ana');
  assert.equal(requests.refuseAll('ben'), 2);
  assert.deepEqual(await Promise.all([ben1, ben2]), ['refused', 'refused']);
  assert.equal(sent.filter((m) => m['type'] === 'withdrawn').length, 2, 'their pages are told');
  assert.equal(requests.size, 1);
  const [id] = requests.waiting('ana').map((m) => m['id']);
  assert.equal(requests.answer('ana', id, {}), true);
  assert.equal(await ana, 'answered');
});
