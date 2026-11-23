/**
 * Redaction follows the value (core section 7.3): an input, output or
 * message is redacted in the audit log, and a message is withheld from an
 * agent, exactly when it was computed from a sensitive value, whatever else
 * the same work read. A condition does not make a value sensitive, and a
 * stored entry without `sensitive: true` is not sensitive whatever was
 * written to it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, def, loadOk, makeHost, openSession } from './helpers.ts';
import { WITHHELD_FROM_AGENT } from '../src/app.ts';

const REDACTED_TEXT = '[redacted]';
import type { App, Host } from '../src/index.ts';

const PIN = 'PIN-9876';
const ctx = { surface: null } as const;

function bankDef(resources: string[] = []) {
  return def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Store.' } },
    state: {
      pin: { type: 'string', initial: PIN, sensitive: true },
      balance: { type: 'number', initial: 10 },
      copied: { type: 'string', initial: '' },
      secretMap: { type: 'any', initial: { 'ssn-111-22-3333': 1 }, sensitive: true },
      secretList: { type: 'any', initial: ['ssn-444-55-6666', 'ssn-444-55-6666'], sensitive: true },
    },
    actions: {
      // The adapter's case: the output does not read pin, though the invocation does.
      deposit: {
        description: 'D.',
        input: { amount: { type: 'number', description: 'A.' } },
        output: 'number',
        require: [{ that: "state.pin != ''", message: 'Set a pin first.' }],
        steps: [{ let: 'check', to: '=state.pin' }, { set: 'state.balance', to: '=state.balance + input.amount' }, { return: '=state.balance' }],
      },
      leak: { description: 'L.', output: 'string', steps: [{ return: "='pin ' + state.pin" }] },
      // A condition does not make the value sensitive.
      size: { description: 'S.', output: 'string', steps: [{ return: "=size(state.pin) > 4 ? 'long' : 'short'" }] },
      check: { description: 'C.', input: { code: { type: 'string', description: 'C.' } }, steps: [{ fail: 'app.wrong', message: "='wrong code ' + input.code" }] },
      inputOnly: { description: 'I.', input: { code: { type: 'string', description: 'C.' } }, steps: [{ let: 'p', to: '=state.pin' }, { fail: 'app.wrong', message: "='no such code ' + input.code" }] },
      viaLet: { description: 'V.', steps: [{ let: 'p', to: '=state.pin' }, { fail: 'app.wrong', message: "='bad ' + p" }] },
      viaRun: { description: 'R.', steps: [{ run: 'check', with: { code: '=state.pin' } }] },
      viaRunClean: { description: 'RC.', steps: [{ run: 'check', with: { code: 'abc' } }] },
      viaCall: { description: 'K.', steps: [{ call: 'kv.get', with: { key: '=state.pin' } }] },
      viaOrElse: { description: 'O.', steps: [{ call: 'kv.get', with: { key: '=state.pin' }, as: 'v', orElse: '=error.message' }, { fail: 'app.wrong', message: '=v' }] },
      viaCondition: { description: 'Q.', steps: [{ fail: 'app.wrong', message: "=state.pin == '' ? 'no pin' : 'has a pin'" }] },
      viaRequire: { description: 'RQ.', require: [{ that: 'false', message: "='pin is ' + state.pin" }], steps: [] },
      copy: { description: 'Cp.', steps: [{ set: 'state.copied', to: '=state.pin' }] },
      viaCopy: { description: 'Vc.', steps: [{ fail: 'app.wrong', message: "='copied ' + state.copied" }] },
      inner: { description: 'In.', input: { a: { type: 'string', description: 'A.' }, b: { type: 'string', description: 'B.' } }, internal: true, steps: [] },
      outer: { description: 'Ou.', steps: [{ run: 'inner', with: { a: '=state.pin', b: 'plain-b' } }] },
      strict: { description: 'St.', internal: true, input: { a: { type: 'number', description: 'A.', required: false }, tags: { type: { type: 'array', items: { type: 'string' }, uniqueItems: true }, description: 'T.', required: false } }, steps: [] },
      viaWholeInput: { description: 'W.', steps: [{ run: 'strict', with: '=state.secretMap' }] },
      viaFieldInput: { description: 'F.', steps: [{ run: 'strict', with: { tags: '=state.secretList' } }] },
      notify: { description: 'Nt.', steps: [{ call: 'kv.put', with: { key: '=state.pin', value: 'Your code has changed.' } }] },
      notifyBad: { description: 'Nb.', steps: [{ call: 'kv.put', with: { key: '=state.secretMap', value: 'Your code has changed.' } }] },
    },
    surfaces: { agent: { tools: { include: ['deposit', 'leak', 'size', 'check', 'inputOnly', 'viaLet', 'viaRun', 'viaRunClean', 'viaCall', 'viaOrElse', 'viaCondition', 'viaRequire', 'copy', 'viaCopy', 'outer', 'viaWholeInput', 'viaFieldInput', 'notify', 'notifyBad'] }, resources: { include: resources } } },
  });
}

async function world(resources: string[] = []): Promise<{ host: Host; owner: App; agent: App }> {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', {
    get: (input) => {
      throw new Error(`no value under ${String(input['key'])}`);
    },
    put: () => true,
  });
  const { host } = makeHost({ providers: [kv] });
  const owner = await loadOk(host, bankDef(resources), alice, 'r');
  const agent = await openSession(host, owner, { id: 'helper', kind: 'agent', name: 'Helper', roles: [], onBehalfOf: alice }, { via: owner });
  return { host, owner, agent };
}

function resultOf(host: Host, record: string): Record<string, unknown> {
  return host.audit.get(record) as unknown as Record<string, unknown>;
}

test('an output not computed from a sensitive value is recorded in full although the invocation read one; one computed from it is redacted', async () => {
  const { host, owner } = await world();
  const d = await owner.invoke('deposit', { amount: 5 }, ctx);
  assert.ok(d.ok);
  assert.equal((resultOf(host, d.record)['data'] as Record<string, unknown>)['output'], 15);
  const l = await owner.invoke('leak', {}, ctx);
  assert.ok(l.ok && l.output === `pin ${PIN}`, 'the caller gets the value as computed');
  assert.equal((resultOf(host, l.record)['data'] as Record<string, unknown>)['output'], REDACTED_TEXT);
  const s = await owner.invoke('size', {}, ctx);
  assert.equal((resultOf(host, s.record)['data'] as Record<string, unknown>)['output'], 'long', 'a condition does not make a value sensitive');
  assert.ok(!JSON.stringify(host.audit.snapshot()).includes(PIN));
});

test('an input field computed from a sensitive value is redacted in the record of the action a run invokes; the other fields are kept', async () => {
  const { host, owner } = await world();
  assert.ok((await owner.invoke('outer', {}, ctx)).ok);
  const inner = host.audit.query({ kind: 'action' }).find((r) => (r.data as Record<string, unknown>)['action'] === 'inner' && (r.data as Record<string, unknown>)['phase'] === 'invoke')!;
  assert.deepEqual((inner.data as Record<string, unknown>)['input'], { a: REDACTED_TEXT, b: 'plain-b' });
});

test('an agent is told the app\'s message unless it was computed from a sensitive value it cannot read, however that value travelled', async () => {
  const { host, agent } = await world();
  const told = async (action: string, input: Record<string, unknown> = {}) => {
    const r = await agent.invoke(action, input, { surface: 'agent' });
    assert.equal(r.ok, false, action);
    return r.ok ? '' : r.error.message;
  };
  // Not computed from anything sensitive: the app's words, though the action read the pin.
  assert.equal(await told('inputOnly', { code: 'X1' }), 'no such code X1');
  assert.equal(await told('viaRunClean'), 'wrong code abc');
  assert.equal(await told('viaCondition'), 'has a pin');
  // A stored entry without sensitive: true is not sensitive, whatever was written to it.
  assert.ok((await agent.invoke('copy', {}, { surface: 'agent' })).ok);
  assert.equal(await told('viaCopy'), `copied ${PIN}`);
  // Computed from the pin: through let, through a run's input field, through a failed call and orElse, in a require message.
  assert.equal(await told('viaLet'), WITHHELD_FROM_AGENT);
  assert.equal(await told('viaRun'), WITHHELD_FROM_AGENT);
  assert.equal(await told('viaCall'), WITHHELD_FROM_AGENT);
  assert.equal(await told('viaOrElse'), WITHHELD_FROM_AGENT);
  assert.equal(await told('viaRequire'), 'this cannot be done now');
  // The audit log redacts the same messages, and only those.
  const log = JSON.stringify(host.audit.query({ kind: 'action' }));
  assert.ok(log.includes('no such code X1'));
  assert.ok(!log.includes(`bad ${PIN}`) && !log.includes(`pin is ${PIN}`) && !log.includes(`wrong code ${PIN}`));
});

test('an agent that may read the sensitive entry as a resource is told the message as computed', async () => {
  const { agent } = await world(['pin']);
  const r = await agent.invoke('viaLet', {}, { surface: 'agent' });
  assert.equal(!r.ok && r.error.message, `bad ${PIN}`);
});

test('a refused input names fields and locates values: an input computed from a sensitive value gives the agent the host\'s words, and the log redacts the message', async () => {
  const { host, agent } = await world();
  for (const action of ['viaWholeInput', 'viaFieldInput']) {
    const r = await agent.invoke(action, {}, { surface: 'agent' });
    assert.equal(r.ok, false, action);
    assert.equal(!r.ok && r.error.code, 'action.invalidInput', action);
    assert.equal(!r.ok && r.error.message, WITHHELD_FROM_AGENT, action);
  }
  const log = JSON.stringify(host.audit.query({}));
  assert.ok(!log.includes('ssn-'), 'no sensitive key or element reaches the log');
});

test('the input of a call is recorded field by field: a field computed from a sensitive value is redacted, the fixed text is kept', async () => {
  const { host, owner } = await world();
  assert.ok((await owner.invoke('notify', {}, ctx)).ok);
  const op = host.audit.query({ kind: 'operation' }).at(-1)!;
  assert.deepEqual((op.data as Record<string, unknown>)['input'], { key: REDACTED_TEXT, value: 'Your code has changed.' });
  // A call whose input does not match the contract: the message, which may quote the input, is withheld.
  const bad = await owner.invoke('notifyBad', {}, ctx);
  assert.equal(bad.ok, false);
  assert.ok(!JSON.stringify(host.audit.query({})).includes('ssn-') && !JSON.stringify(host.audit.query({})).includes(PIN));
});
