import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADD_FILE_TOOL, CHANGES_TOOL } from '../src/index.ts';
import type { AgentFileRef, AgentFiles, FileRefHolder } from '../src/index.ts';
import type { DelegationSpec } from '@openappdefinition/runtime';
import { CORE, agentFor, agentSession, alice, connect, errorOf, loadOk, makeHost, outputOf, readText } from './helpers.ts';

/** An app that keeps documents an agent hands it: a tool that takes a file, and the files in state. */
const DOCS = {
  oad: '0.2',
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
function hostFiles(): { files: AgentFiles; given: { uri: string; id?: string }[]; holders: FileRefHolder[]; added: { name: string; mediaType: string; bytes: number[] }[] } {
  const given: { uri: string; id?: string }[] = [];
  const holders: FileRefHolder[] = [];
  const added: { name: string; mediaType: string; bytes: number[] }[] = [];
  let n = 0;
  const files: AgentFiles = {
    given: (ref, holder) => {
      given.push(ref);
      holders.push(holder);
    },
    add: (file, holder): AgentFileRef => {
      if (file.name === 'forbidden.txt') throw new Error('this host does not keep that file');
      holders.push(holder);
      added.push({ name: file.name, mediaType: file.mediaType, bytes: [...file.bytes] });
      n++;
      return { id: `file-${n}`, name: file.name, mediaType: file.mediaType, size: file.bytes.byteLength, uri: `oad-file:secret-${n}` };
    },
    maxBytes: 16,
  };
  return { files, given, holders, added };
}

async function setup(spec: DelegationSpec, files?: AgentFiles) {
  // The runtime asks its host about every file reference in an agent's input; this one accepts those it issued.
  const { host } = makeHost({ fileRefs: { accepts: (ref) => ref.uri.startsWith('oad-file:') } });
  const app = await loadOk(host, DOCS);
  const agent = agentFor(alice);
  const session = await agentSession(host, app, agent, spec);
  const s = await connect({ host, app: session, ...(files === undefined ? {} : { files }) });
  return { host, app, agent, session, s, base: `oad://com.example.docs/${encodeURIComponent(app.ref.instance)}` };
}

test('an agent that may call a tool taking a file is offered host_add_file, and the file it hands over comes back as a reference it was given', async () => {
  const h = hostFiles();
  const { s, app, agent } = await setup({ actions: '*', resources: '*' }, h.files);
  const { tools } = await s.client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['count', ADD_FILE_TOOL, 'keep', CHANGES_TOOL].sort());
  const tool = tools.find((t) => t.name === ADD_FILE_TOOL)!;
  assert.deepEqual(tool.inputSchema.required, ['name', 'mediaType', 'data']);
  assert.match(tool.description ?? '', /up to 16 bytes/);

  const ref = outputOf(await s.call(ADD_FILE_TOOL, { name: 'receipt.png', mediaType: 'image/png', data: Buffer.from([1, 2, 3]).toString('base64') }));
  assert.deepEqual(ref, { id: 'file-1', name: 'receipt.png', mediaType: 'image/png', size: 3, uri: 'oad-file:secret-1' });
  assert.deepEqual(h.added, [{ name: 'receipt.png', mediaType: 'image/png', bytes: [1, 2, 3] }]);
  assert.deepEqual(h.given, [{ uri: 'oad-file:secret-1', id: 'file-1' }], 'the host is told the agent holds it');
  // Both times the host is told for whom: this agent, on this instance.
  assert.deepEqual(h.holders, [{ app: { ...app.ref }, agent }, { app: { ...app.ref }, agent }].map((x) => ({ app: { id: x.app.id, instance: x.app.instance }, agent: x.agent })));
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
  await refused({ name: 'forbidden.txt', mediaType: 'text/plain', data: 'QQ==' }, /does not keep that file/);
  assert.deepEqual(h.added, []);
  assert.deepEqual(h.given, []);
  const records = host.audit.query({ kind: 'action', outcome: 'error' });
  assert.ok(records.length >= 7 && records.every((r) => (r.data as { action?: unknown }).action === ADD_FILE_TOOL), 'refusals are recorded like the adapter\'s others');
  await s.close();
});

test('host_add_file refuses a name, a media type or content outside what it states, before the host is asked', async () => {
  const h = hostFiles();
  const { s, host } = await setup({ actions: '*', resources: '*' }, h.files);
  const before = host.audit.query({ kind: 'action', outcome: 'error' }).length;
  const ok = { name: 'a.txt', mediaType: 'text/plain', data: 'QQ==' };
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ ...ok, name: '' }, /the name is empty/],
    [{ ...ok, name: 'a'.repeat(256) }, /longer than 255 characters/],
    [{ ...ok, name: '../../../etc/' + 'a'.repeat(3000) + '\u0000.png\n' }, /longer than 255 characters/],
    [{ ...ok, name: 'dir/a.txt' }, /no slash, backslash or control character/],
    [{ ...ok, name: 'dir\\a.txt' }, /no slash, backslash or control character/],
    [{ ...ok, name: 'a\u0000.txt' }, /no slash, backslash or control character/],
    [{ ...ok, name: 'a.txt\n' }, /no slash, backslash or control character/],
    [{ ...ok, name: 'a\u007f.txt' }, /no slash, backslash or control character/],
    [{ ...ok, name: '.' }, /not \. or \.\./],
    [{ ...ok, name: '..' }, /not \. or \.\./],
    [{ ...ok, mediaType: '' }, /media type/],
    [{ ...ok, mediaType: 'not a media type\r\nX-Injected: 1' }, /media type/],
    [{ ...ok, mediaType: 'text/plain; charset=utf-8' }, /without parameters/],
    [{ ...ok, mediaType: 'text' }, /media type/],
    [{ ...ok, mediaType: 'text/' }, /media type/],
    [{ ...ok, mediaType: `${'a'.repeat(128)}/plain` }, /media type/],
    [{ ...ok, mediaType: `text/${'a'.repeat(128)}` }, /media type/],
    [{ ...ok, data: '' }, /the file is empty/],
  ];
  for (const [args, pattern] of cases) {
    const e = errorOf(await s.call(ADD_FILE_TOOL, args));
    assert.equal(e.code, 'action.invalidInput', JSON.stringify(args).slice(0, 80));
    assert.match(e.message, pattern);
  }
  assert.deepEqual(h.added, [], 'the host was never asked');
  assert.equal(host.audit.query({ kind: 'action', outcome: 'error' }).length - before, cases.length, 'each refusal is recorded');
  assert.equal(outputOf(await s.call(ADD_FILE_TOOL, { ...ok, name: 'a'.repeat(255), mediaType: `${'a'.repeat(127)}/vnd.x+json` })) !== undefined, true, 'the limits themselves are taken');
  assert.equal(h.added.length, 1);
  await s.close();
});

test('host_add_file says so, in its answer and in the log, when the host keeps a file and returns no usable reference', async () => {
  let stored = 0;
  const files: AgentFiles = {
    given: () => {},
    add: (file) => {
      stored++;
      return (file.name === 'nameless.txt' ? { id: 'x', name: '', mediaType: 'text/plain', uri: 'oad-file:1' } : { id: 'x' }) as unknown as AgentFileRef;
    },
  };
  const { s, host } = await setup({ actions: '*', resources: '*' }, files);
  for (const name of ['a.txt', 'nameless.txt']) {
    const e = errorOf(await s.call(ADD_FILE_TOOL, { name, mediaType: 'text/plain', data: 'QQ==' }));
    assert.deepEqual(e, { code: 'action.failed', message: 'The host did not issue a reference for the file.' });
  }
  assert.equal(stored, 2, 'the host kept both, and removing them is its own to do');
  const records = host.audit.query({ kind: 'action', outcome: 'error' }).filter((r) => (r.data as { action?: unknown }).action === ADD_FILE_TOOL);
  assert.deepEqual(records.map((r) => r.error?.code), ['action.failed', 'action.failed']);
  await s.close();
});

test('no file tool for an agent that may call no tool taking a file, or when the host keeps no files', async () => {
  const h = hostFiles();
  const narrow = await setup({ actions: ['count'], resources: '*' }, h.files);
  assert.deepEqual((await narrow.s.client.listTools()).tools.map((t) => t.name), ['count', CHANGES_TOOL]);
  const asUnknown = errorOf(await narrow.s.call(ADD_FILE_TOOL, { name: 'a.txt', mediaType: 'text/plain', data: '' }));
  const unknown = errorOf(await narrow.s.call('noSuchTool', {}));
  assert.deepEqual(asUnknown, unknown, 'refused exactly like a name that does not exist');
  await narrow.s.close();

  const plain = await setup({ actions: '*', resources: '*' });
  assert.deepEqual((await plain.s.client.listTools()).tools.map((t) => t.name).sort(), ['count', 'keep', CHANGES_TOOL].sort());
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

/**
 * A host that keeps, per instance and agent, the references it was told each
 * agent received, and accepts a reference back only from that agent on that
 * instance: the runtime passes the instance the call is made on.
 */
function trackingHost() {
  const kept = new Set<string>();
  const key = (app: { id: string; instance: string }, agent: { id: string }, ref: { uri: string }): string => JSON.stringify([app.id, app.instance, agent.id, ref.uri]);
  const { host } = makeHost({ fileRefs: { accepts: (ref, principal, app) => kept.has(key(app, principal, ref)) } });
  let n = 0;
  const files: AgentFiles = {
    given: (ref, holder) => void kept.add(key(holder.app, holder.agent, ref)),
    add: (file): AgentFileRef => ({ id: `f${++n}`, name: file.name, mediaType: file.mediaType, size: file.bytes.byteLength, uri: `oad-file:${n}` }),
  };
  return { host, files };
}

test('a reference is good only for the agent it was issued to', async () => {
  const { host, files } = trackingHost();
  const app = await loadOk(host, DOCS);
  const first = await connect({ host, app: await agentSession(host, app, agentFor(alice, 'agent-a')), files });
  const second = await connect({ host, app: await agentSession(host, app, agentFor(alice, 'agent-b')), files });
  const ref = outputOf(await first.call(ADD_FILE_TOOL, { name: 'a.txt', mediaType: 'text/plain', data: 'QQ==' }));
  assert.deepEqual(outputOf(await first.call('keep', { file: ref })), ref);
  assert.equal(errorOf(await second.call('keep', { file: ref })).code, 'action.invalidInput', "another agent's reference is refused");
  await first.close();
  await second.close();
});

test('a reference is good only on the instance it was issued for, even for the same agent', async () => {
  const { host, files } = trackingHost();
  const appA = await loadOk(host, DOCS, alice, 'home');
  const appB = await loadOk(host, DOCS, alice, 'work');
  const agent = agentFor(alice, 'agent-a');
  const onA = await connect({ host, app: await agentSession(host, appA, agent), files });
  const onB = await connect({ host, app: await agentSession(host, appB, agent), files });
  const ref = outputOf(await onA.call(ADD_FILE_TOOL, { name: 'a.txt', mediaType: 'text/plain', data: 'QQ==' }));
  assert.deepEqual(outputOf(await onA.call('keep', { file: ref })), ref);
  assert.equal(errorOf(await onB.call('keep', { file: ref })).code, 'action.invalidInput', 'a reference of another instance is refused');
  assert.equal(outputOf(await onB.call('count')), 0, 'nothing was kept on the other instance');
  await onA.close();
  await onB.close();
});

test('the files option is checked', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, DOCS);
  const session = await agentSession(host, app, agentFor(alice));
  await assert.rejects(connect({ host, app: session, files: {} as AgentFiles }), /given function/);
  await assert.rejects(connect({ host, app: session, files: { given: () => {}, add: 1 } as unknown as AgentFiles }), /add must be a function/);
  await assert.rejects(connect({ host, app: session, files: { given: () => {}, maxBytes: 0 } }), /maxBytes/);
});
