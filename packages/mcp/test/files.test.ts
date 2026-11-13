import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADD_FILE_TOOL } from '../src/index.ts';
import type { AgentFileRef, AgentFiles } from '../src/index.ts';
import { CORE, agentFor, alice, connect, delegate, errorOf, loadOk, makeHost, outputOf, readText } from './helpers.ts';

/** An app that keeps documents an agent hands it: a tool that takes a file, and the files in state. */
const DOCS = {
  oad: '0.1',
  id: 'com.example.docs',
  version: '1.0.0',
  meta: { name: 'Docs', description: 'Keeps documents.' },
  uses: { catalogs: { core: CORE } },
  state: { docs: { type: 'core:FileRef[]', initial: [], description: 'The documents kept.' } },
  actions: {
    keep: { description: 'Keeps a document.', input: { file: { type: 'core:FileRef' } }, steps: [{ set: 'state.docs', to: '=state.docs + [input.file]' }, { return: '=input.file' }], output: 'core:FileRef' },
    count: { description: 'How many documents are kept.', steps: [{ return: '=size(state.docs)' }], output: 'integer' },
  },
  surfaces: { agent: { instructions: 'Keep documents.' } },
};

/** The host's side: files it keeps and the references it was told the agent received. */
function hostFiles(): { files: AgentFiles; given: { uri: string; id?: string }[]; added: { name: string; mediaType: string; bytes: number[] }[] } {
  const given: { uri: string; id?: string }[] = [];
  const added: { name: string; mediaType: string; bytes: number[] }[] = [];
  let n = 0;
  const files: AgentFiles = {
    given: (ref) => {
      given.push(ref);
    },
    add: (file): AgentFileRef => {
      if (file.name.includes('/')) throw new Error('name must be a file name, not a path');
      added.push({ name: file.name, mediaType: file.mediaType, bytes: [...file.bytes] });
      n++;
      return { id: `file-${n}`, name: file.name, mediaType: file.mediaType, size: file.bytes.byteLength, uri: `oad-file:secret-${n}` };
    },
    maxBytes: 16,
  };
  return { files, given, added };
}

async function setup(spec: { actions: '*' | string[]; resources: '*' | string[] }, files?: AgentFiles) {
  // The runtime asks its host about every file reference in an agent's input; this one accepts those it issued.
  const { host } = makeHost({ fileRefs: { accepts: (ref) => ref.uri.startsWith('oad-file:') } });
  const app = await loadOk(host, DOCS);
  const agent = agentFor(alice);
  delegate(host, app, agent, spec);
  const s = await connect({ host, app, principal: agent, ...(files === undefined ? {} : { files }) });
  return { host, app, agent, s, base: `oad://com.example.docs/${encodeURIComponent(app.ref.instance)}` };
}

test('an agent that may call a tool taking a file is offered host_add_file, and the file it hands over comes back as a reference it was given', async () => {
  const h = hostFiles();
  const { s } = await setup({ actions: '*', resources: '*' }, h.files);
  const { tools } = await s.client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['count', ADD_FILE_TOOL, 'keep'].sort());
  const tool = tools.find((t) => t.name === ADD_FILE_TOOL)!;
  assert.deepEqual(tool.inputSchema.required, ['name', 'mediaType', 'data']);
  assert.match(tool.description ?? '', /up to 16 bytes/);

  const ref = outputOf(await s.call(ADD_FILE_TOOL, { name: 'receipt.png', mediaType: 'image/png', data: Buffer.from([1, 2, 3]).toString('base64') }));
  assert.deepEqual(ref, { id: 'file-1', name: 'receipt.png', mediaType: 'image/png', size: 3, uri: 'oad-file:secret-1' });
  assert.deepEqual(h.added, [{ name: 'receipt.png', mediaType: 'image/png', bytes: [1, 2, 3] }]);
  assert.deepEqual(h.given, [{ uri: 'oad-file:secret-1', id: 'file-1' }], 'the host is told the agent holds it');
  await s.close();
});

test('host_add_file refuses what is not a file it can take, with the host\'s reason', async () => {
  const h = hostFiles();
  const { s, host } = await setup({ actions: '*', resources: '*' }, h.files);
  const refused = async (args: unknown, pattern: RegExp): Promise<void> => {
    const e = errorOf(await s.call(ADD_FILE_TOOL, args));
    assert.equal(e.code, 'action.invalidInput');
    assert.match(e.message, pattern);
  };
  await refused({ name: 'a.txt', mediaType: 'text/plain', data: 'not base64!' }, /not base64/);
  await refused({ name: 'a.txt', mediaType: 'text/plain', data: 'QQ=' }, /not base64/);
  await refused({ name: 'a.txt', mediaType: 'text/plain', data: 'QR==' }, /not base64/);
  await refused({ name: 'a.txt', mediaType: 'text/plain', data: Buffer.alloc(17).toString('base64') }, /larger than 16 bytes/);
  await refused({ name: 'a.txt', mediaType: 'text/plain' }, /needs a name, a media type/);
  await refused({ name: 'a.txt', mediaType: 'text/plain', data: '', extra: 1 }, /only name, mediaType and data/);
  await refused({ name: '../a.txt', mediaType: 'text/plain', data: '' }, /not a path/);
  assert.deepEqual(h.added, []);
  assert.deepEqual(h.given, []);
  const records = host.audit.query({ kind: 'action', outcome: 'error' });
  assert.ok(records.length >= 7 && records.every((r) => (r.data as { action?: unknown }).action === ADD_FILE_TOOL), 'refusals are recorded like the adapter\'s others');
  await s.close();
});

test('no file tool for an agent that may call no tool taking a file, or when the host keeps no files', async () => {
  const h = hostFiles();
  const narrow = await setup({ actions: ['count'], resources: '*' }, h.files);
  assert.deepEqual((await narrow.s.client.listTools()).tools.map((t) => t.name), ['count']);
  const asUnknown = errorOf(await narrow.s.call(ADD_FILE_TOOL, { name: 'a.txt', mediaType: 'text/plain', data: '' }));
  const unknown = errorOf(await narrow.s.call('noSuchTool', {}));
  assert.deepEqual(asUnknown, unknown, 'refused exactly like a name that does not exist');
  await narrow.s.close();

  const plain = await setup({ actions: '*', resources: '*' });
  assert.deepEqual((await plain.s.client.listTools()).tools.map((t) => t.name).sort(), ['count', 'keep']);
  await plain.s.close();
});

test('file references the agent receives in a tool output or a resource are reported to the host', async () => {
  const h = hostFiles();
  const { s, base } = await setup({ actions: '*', resources: '*' }, h.files);
  const doc = { id: 'kept-1', name: 'a.pdf', mediaType: 'application/pdf', uri: 'oad-file:kept-1' };
  const out = outputOf(await s.call('keep', { file: doc }));
  assert.deepEqual(out, doc);
  assert.deepEqual(h.given, [{ uri: 'oad-file:kept-1', id: 'kept-1' }]);
  h.given.length = 0;
  const text = await readText(s.client, `${base}/state/docs`);
  assert.deepEqual(JSON.parse(text), [doc]);
  assert.deepEqual(h.given, [{ uri: 'oad-file:kept-1', id: 'kept-1' }]);
  await s.close();
});

test('the files option is checked', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, DOCS);
  const agent = agentFor(alice);
  await assert.rejects(connect({ host, app, principal: agent, files: {} as AgentFiles }), /given function/);
  await assert.rejects(connect({ host, app, principal: agent, files: { given: () => {}, add: 1 } as unknown as AgentFiles }), /add must be a function/);
  await assert.rejects(connect({ host, app, principal: agent, files: { given: () => {}, maxBytes: 0 } }), /maxBytes/);
});
