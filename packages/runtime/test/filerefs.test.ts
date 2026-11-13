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

async function setup(fileRefs?: FileRefPolicy): Promise<{ app: App; agent: Principal; seen: unknown[] }> {
  const seen: unknown[] = [];
  const policy: FileRefPolicy | undefined =
    fileRefs === undefined
      ? undefined
      : {
          accepts(ref, principal) {
            seen.push({ ref, principal: principal.id });
            return fileRefs.accepts(ref, principal);
          },
        };
  const { host } = makeHost(policy === undefined ? {} : { fileRefs: policy });
  const app = await loadOk(host, fileDef);
  const agent = agentFor(alice);
  const access = host.grants.list({ kind: 'access', holder: 'alice' })[0]!;
  host.grants.delegate(access.id, agent, { actions: ['attach', 'file'], resources: [] }, alice);
  return { app, agent, seen };
}

const onlyIssued: FileRefPolicy = { accepts: (ref) => ref.uri === issued.uri && ref.id === issued.id };

test('an agent may pass only file references the host accepts, at any depth of the declared input', async () => {
  const { app, agent, seen } = await setup(onlyIssued);
  const as = { principal: agent, surface: 'agent' } as const;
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
  const { app, agent } = await setup();
  const refused = await app.invoke('attach', { file: issued }, { principal: agent, surface: 'agent' });
  assert.equal(!refused.ok && refused.error.code, 'action.invalidInput');
  assert.ok((await app.invoke('attach', { file: forged }, { principal: alice, surface: null })).ok);
});
