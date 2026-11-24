/**
 * What the look gives reaches the tools: `show`, and the warnings of the
 * checks with their count in the results of create_app and change_app.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DESCRIPTIONS } from '../src/server.ts';
import { counter } from './drafts-fixtures.ts';
import { connected } from './server-helpers.ts';

/** Rules that run each day: each gives the warning that a timed rule has no background run. */
function ticking(n: number): Record<string, unknown> {
  const rules: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) rules[`tick${i}`] = { description: 'Counts each day.', when: { every: 'P1D' }, do: [{ set: 'state.count', to: '=state.count + 1' }] };
  return rules;
}

test('create_app and change_app say how many warnings the checks gave and list them, at most 20', async (t) => {
  const c = await connected(t);
  const made = await c.call('create_app', { name: 'ticks', definition: counter({ rules: ticking(23) }), intent: 'count the days' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  const head = /\nThe checks gave (\d+) warnings \(fix them with change_app\):\n((?:- .*\n){20})- and (\d+) more, not listed; fix these first and the next result lists the rest\n/.exec(made.text);
  assert.ok(head !== null, made.text);
  assert.ok(Number(head[1]) >= 23);
  assert.equal(Number(head[3]), Number(head[1]) - 20);
  assert.match(head[2]!, /^- trigger\.noBackground at \/rules\/tick/);

  const changed = await c.call('change_app', { name: 'ticks', patch: [{ op: 'replace', path: '/rules', value: ticking(1) }], intent: 'one rule' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.match(changed.text, /\nThe checks gave 1 warning \(fix them with change_app\):\n- trigger\.noBackground at \/rules\/tick0[^\n]*$/);

  const clean = await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' });
  assert.doesNotMatch(clean.text, /The checks gave/);
});

test('look_at_app takes show, and refuses any other value before the look runs', async (t) => {
  const c = await connected(t);
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' })).isError, false);
  const last = await c.call('look_at_app', { name: 'counter', acts: [{ press: 'Add one' }, { press: 'Add one' }], show: 'last' });
  assert.equal(last.isError, false, last.text.slice(0, 400));
  assert.equal(last.text.match(/\(not printed: with show "last", only the last screen is printed whole\)/g)?.length, 2);
  assert.match(last.text, /screen 3: press "Add one"[\s\S]*"Count 2"/);
  for (const show of ['first', '', 1, null, ['last']]) {
    const r = await c.call('look_at_app', { name: 'counter', show });
    assert.equal(r.isError, true, String(show));
    assert.equal(r.text, 'look_at_app: show must be "all" or "last".');
  }
  // The description names what the look now does and prints.
  for (const words of ['"last"', 'at least 3 characters', 'checks:', 'clock:', 'how many acts were not tried', 'a table row is pressed by its whole text', 'the text of one of its cells', 'the walk goes on', '(40%)', 'shown as a plain number because the host knows no currency', 'always prints the last screen whole', '(currency EUR)', '"nth" counts rows', 'is printed as a JSON string', 'offered by their number', 'in quotes, and the walk goes on']) assert.ok(DESCRIPTIONS.look_at_app.includes(words), words);
});
