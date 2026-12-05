/**
 * The most acts one look_at_app does is a setting of the tool server
 * (`maxActs`): the description and the input of the tool say the number in
 * force, a look does that many, and more are refused with words that name
 * the option that raises it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuthoringServer } from '../src/server.ts';
import { DEFAULT_MAX_ACTS, MAX_ACTS_CEILING } from '../src/look.ts';
import { counter, tempRoot } from './drafts-fixtures.ts';
import { connected } from './server-helpers.ts';
import type { Connected } from './server-helpers.ts';

const presses = (n: number) => Array.from({ length: n }, () => ({ press: 'Add one' }));

/** The description of look_at_app and the bound of its input acts, as tools/list gives them. */
async function listed(c: Connected): Promise<{ description: string; maxItems: unknown }> {
  const { tools } = await c.client.listTools();
  const tool = tools.find((t) => t.name === 'look_at_app')!;
  const acts = (tool.inputSchema.properties as Record<string, { maxItems?: unknown; description?: string }>)['acts']!;
  assert.match(acts.description ?? '', new RegExp(`at most ${String(acts.maxItems)}\\.`));
  return { description: tool.description ?? '', maxItems: acts.maxItems };
}

function refusalWords(given: number, most: number): string {
  return `look_at_app: acts lists ${given} acts; a look does at most ${most} (the setting maxActs is ${most}, and the person who runs these tools can raise it with oad author --max-acts), and each look starts from the app's first state. Give at most ${most} acts, or ask the person to raise the setting.`;
}

test('a server with the default setting does 100 acts in a look, and refuses one more with words that name the option', async (t) => {
  assert.equal(DEFAULT_MAX_ACTS, 100);
  const c = await connected(t);
  const { description, maxItems } = await listed(c);
  assert.equal(maxItems, 100);
  assert.match(description, /With acts, they run in order \(at most 100, a setting of the person who runs these tools\)/);
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' })).isError, false);
  const done = await c.call('look_at_app', { name: 'counter', acts: presses(100) });
  assert.equal(done.isError, false, done.text.slice(0, 400));
  assert.match(done.text, /\nscreen 101: press "Add one"\n/);
  assert.doesNotMatch(done.text, /\nscreen 102:/);
  assert.doesNotMatch(done.text, /a look does at most/);
  const beyond = await c.call('look_at_app', { name: 'counter', acts: presses(101) });
  assert.equal(beyond.isError, true);
  assert.ok(beyond.text.includes(refusalWords(101, 100)), beyond.text);
});

test('a server set to 3 does 3 acts and names the option for a fourth; one set to 150 does 150', async (t) => {
  const three = await connected(t, { maxActs: 3 });
  const small = await listed(three);
  assert.equal(small.maxItems, 3);
  assert.match(small.description, /\(at most 3, a setting of the person who runs these tools\)/);
  assert.equal((await three.call('create_app', { name: 'counter', definition: counter(), intent: 'count' })).isError, false);
  const done = await three.call('look_at_app', { name: 'counter', acts: presses(3) });
  assert.equal(done.isError, false, done.text.slice(0, 400));
  assert.match(done.text, /\nscreen 4: press "Add one"\n/);
  const beyond = await three.call('look_at_app', { name: 'counter', acts: presses(4) });
  assert.equal(beyond.isError, true);
  assert.ok(beyond.text.includes(refusalWords(4, 3)), beyond.text);

  const many = await connected(t, { maxActs: 150 });
  assert.equal((await listed(many)).maxItems, 150);
  assert.equal((await many.call('create_app', { name: 'counter', definition: counter(), intent: 'count' })).isError, false);
  const all = await many.call('look_at_app', { name: 'counter', acts: presses(150) });
  assert.equal(all.isError, false, all.text.slice(0, 400));
  assert.match(all.text, /\nscreen 151: press "Add one"\n/);
  assert.doesNotMatch(all.text, /a look does at most|time limit/);
});

test('the setting maxActs is a whole number from 1 to the ceiling; anything else stops the server from starting', async (t) => {
  assert.equal(MAX_ACTS_CEILING, 1000);
  for (const bad of [0, -3, MAX_ACTS_CEILING + 1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '40' as unknown as number]) {
    await assert.rejects(createAuthoringServer({ drafts: tempRoot(t).drafts, maxActs: bad }), { message: `The most acts one look does (maxActs) must be a whole number from 1 to ${MAX_ACTS_CEILING}.` }, String(bad));
  }
  for (const good of [1, MAX_ACTS_CEILING]) {
    const c = await connected(t, { maxActs: good });
    assert.equal((await listed(c)).maxItems, good);
  }
});
