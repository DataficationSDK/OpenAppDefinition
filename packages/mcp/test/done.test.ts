/**
 * What an action says once it has been done reaches the agent in the tool
 * result, as a text of its own after the output's, so that the output and
 * its structured content stay exactly as the output schema describes them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECRET_PIN, agentFor, agentSession, alice, connect, errorOf, loadOk, makeHost, outputOf, savings } from './helpers.ts';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** The savings app, whose actions say what they did. */
function saying() {
  const d = savings() as unknown as { actions: Record<string, Record<string, unknown>> };
  d.actions['deposit']!['done'] = { message: '=`Saved ${input.amount}; ${output.remaining} to go.`' };
  d.actions['setGoal']!['done'] = { message: 'The goal is set.' };
  d.actions['failPlain']!['done'] = { message: 'Never said.' };
  d.actions['checkPin']!['done'] = { message: '=`Right: the code is ${state.pin}.`' };
  return d;
}

async function setup() {
  const { host } = makeHost();
  const app = await loadOk(host, saying());
  const session = await agentSession(host, app, agentFor(alice));
  const s = await connect({ host, app: session });
  return { app, s };
}

/** The texts of a result after the first, which holds the output. */
const after = (r: CallToolResult): unknown[] => r.content.slice(1).map((c) => (c.type === 'text' ? JSON.parse(c.text) : c));

test('a call that succeeds carries the message after the output, and the structured content is the output alone', async () => {
  const { s } = await setup();
  const r = await s.call('deposit', { amount: 30 });
  assert.deepEqual(outputOf(r), { saved: 30, remaining: 70 });
  assert.deepEqual(r.structuredContent, { saved: 30, remaining: 70 });
  assert.deepEqual(after(r), [{ done: { message: 'Saved 30; 70 to go.' } }]);
  // The SDK client's own output validation accepts the result as it is.
  const viaClient = await s.client.callTool({ name: 'deposit', arguments: { amount: 5 } });
  assert.deepEqual(viaClient.structuredContent, { saved: 35, remaining: 65 });
  const goal = await s.call('setGoal', { amount: 200 });
  assert.equal(outputOf(goal), null);
  assert.deepEqual(after(goal), [{ done: { message: 'The goal is set.' } }]);
  // An action without a message adds nothing.
  assert.deepEqual(after(await s.call('total')), []);
  await s.close();
});

test('a call that fails says nothing done, and a message made from a value the agent may not read is the host\'s words', async () => {
  const { s, app } = await setup();
  const failed = await s.call('failPlain');
  assert.deepEqual(errorOf(failed), { code: 'demo.failed', message: 'plain failure' });
  assert.equal(failed.content.length, 1);
  assert.ok((await app.invoke('setPin', { value: SECRET_PIN }, { surface: null })).ok);
  const right = await s.call('checkPin', { guess: SECRET_PIN });
  const said = after(right) as { done: { message: string; by?: string } }[];
  assert.equal(said.length, 1);
  assert.equal(said[0]!.done.by, 'host');
  assert.doesNotMatch(JSON.stringify(right), /7319/);
  await s.close();
});
