/**
 * File references an agent passes in action input must be ones the host
 * issued (`HostConfig.fileRefs`), wherever the declared input type places
 * the core `FileRef`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentFor, alice, def, loadOk, makeHost } from './helpers.ts';
import type { App, FileRefPolicy, Principal } from '../src/index.ts';

const fileDef = def({
  types: {
    Receipt: { type: 'object', properties: { amount: { type: 'number' }, file: { $ref: 'core:FileRef' } }, required: ['amount'], additionalProperties: false },
    Scan: { $ref: 'core:FileRef' },
  },
  state: { n: { type: 'integer', initial: 0 } },
  actions: {
    attach: { description: 'A.', input: { file: { type: 'core:FileRef', description: 'f' } }, steps: [{ set: 'state.n', to: '=state.n + 1' }] },
    file: { description: 'F.', input: { receipts: { type: 'Receipt[]', description: 'r' }, scan: { type: 'Scan?', required: false, description: 's' } }, steps: [{ set: 'state.n', to: '=state.n + 1' }] },
  },
  surfaces: { agent: {} },
});

const issued = { id: 'f1', name: 'a.png', mediaType: 'image/png', uri: 'host-file:f1' };
const forged = { id: 'f9', name: 'b.png', mediaType: 'image/png', uri: 'host-file:f9' };

async function setup(fileRefs?: FileRefPolicy): Promise<{ app: App; ag: App; agent: Principal; seen: unknown[] }> {
  const seen: unknown[] = [];
  const policy: FileRefPolicy | undefined =
    fileRefs === undefined
      ? undefined
      : {
          accepts(ref, principal, app) {
            seen.push({ ref, principal: principal.id });
            return fileRefs.accepts(ref, principal, app);
          },
        };
  const { host } = makeHost(policy === undefined ? {} : { fileRefs: policy });
  const app = await loadOk(host, fileDef, alice, 'files');
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, { actions: ['attach', 'file'], resources: [] }).ok);
  const ag = await loadOk(host, fileDef, agent, 'files');
  return { app, ag, agent, seen };
}

const onlyIssued: FileRefPolicy = { accepts: (ref) => ref.uri === issued.uri && ref.id === issued.id };

test('an agent may pass only file references the host accepts, at any depth of the declared input', async () => {
  const { ag: app, agent, seen } = await setup(onlyIssued);
  const as = { surface: 'agent' } as const;
  assert.ok((await app.invoke('attach', { file: issued }, as)).ok);
  assert.deepEqual(seen, [{ ref: { uri: issued.uri, id: issued.id }, principal: agent.id }]);

  const refused = await app.invoke('attach', { file: forged }, as);
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  assert.equal(!refused.ok && refused.error.message, 'a file reference in the input is not one this host issued');

  const nested = await app.invoke('file', { receipts: [{ amount: 1, file: issued }, { amount: 2, file: forged }] }, as);
  assert.equal(!nested.ok && nested.error.code, 'action.invalidInput', 'inside a list of a named object type');
  const named = await app.invoke('file', { receipts: [{ amount: 1 }], scan: forged }, as);
  assert.equal(!named.ok && named.error.code, 'action.invalidInput', 'through a named type that is itself a FileRef');
  assert.ok((await app.invoke('file', { receipts: [{ amount: 1, file: issued }], scan: issued }, as)).ok);
  assert.ok((await app.invoke('file', { receipts: [{ amount: 1 }], scan: null }, as)).ok, 'no reference, nothing to check');
});

test('without the hook an agent may pass no file reference; a person is not checked here', async () => {
  const { app, ag } = await setup();
  const refused = await ag.invoke('attach', { file: issued }, { surface: 'agent' });
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  assert.ok((await app.invoke('attach', { file: forged }, { surface: null })).ok);
});

test('a file reference is good for one instance: the policy is told the instance, and a reference issued on another is refused', async () => {
  // The host issued `issued` on the instance named files only; a policy written with two parameters keeps working.
  const perInstance: FileRefPolicy = { accepts: (ref, _principal, app) => app.instance === 'files' && ref.id === issued.id };
  const twoParams = { accepts: (ref: { uri: string; id?: string }) => ref.id === issued.id } as FileRefPolicy;
  const { host } = makeHost({ fileRefs: perInstance });
  const agent = agentFor(alice);
  for (const name of ['files', 'other']) {
    const owner = await loadOk(host, fileDef, alice, name);
    assert.ok(owner.delegate(agent, { actions: ['attach'], resources: [] }).ok);
  }
  const onA = await loadOk(host, fileDef, agent, 'files');
  const onB = await loadOk(host, fileDef, agent, 'other');
  assert.ok((await onA.invoke('attach', { file: issued }, { surface: 'agent' })).ok);
  const refused = await onB.invoke('attach', { file: issued }, { surface: 'agent' });
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  const { host: h2 } = makeHost({ fileRefs: twoParams });
  const owner = await loadOk(h2, fileDef, alice, 'files');
  assert.ok(owner.delegate(agent, { actions: ['attach'], resources: [] }).ok);
  assert.ok((await (await loadOk(h2, fileDef, agent, 'files')).invoke('attach', { file: issued }, { surface: 'agent' })).ok);
});
