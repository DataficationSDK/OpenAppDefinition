/**
 * What the tools' answers and records are held to when a model chooses the
 * inputs: texts built only when they fit, an id that stays, and authors that
 * are true.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '@openappdefinition/core';
import type { History } from '@openappdefinition/core';
import { OUTSIDE_INTENT, STARTED_INTENT, TOOLS_AUTHOR } from '../src/drafts.ts';
import { DEFAULT_AUTHOR_ID, MAX_READ_CHARS } from '../src/server.ts';
import { counter, readDefinition, readHistoryFile } from './drafts-fixtures.ts';
import { STALLS_WORKED_OUT } from './drafts-thread-entry.ts';
import { connected } from './server-helpers.ts';

function deepList(depth: number, n: number): unknown {
  let v: unknown = new Array(n).fill(0);
  for (let i = 0; i < depth; i++) v = [v];
  return v;
}

test('read_app gives a deep definition compact and whole when its indented text would pass the cut, without building that text', async (t) => {
  const c = await connected(t);
  const definition = counter({ extensions: { 'com.example.deep': { v: deepList(240, 20_000) } } });
  assert.ok(!(await c.call('create_app', { name: 'deep', definition, intent: 'Make it' })).isError);
  const real = JSON.stringify;
  let longest = 0;
  JSON.stringify = function (value: unknown, replacer?: unknown, space?: string | number): string {
    const out = real(value, replacer as never, space);
    if (space !== undefined && typeof out === 'string') longest = Math.max(longest, out.length);
    return out;
  } as typeof JSON.stringify;
  let read: { text: string; isError: boolean };
  try {
    read = await c.call('read_app', { name: 'deep' });
  } finally {
    JSON.stringify = real;
  }
  assert.ok(!read.isError, read.text);
  assert.ok(longest <= MAX_READ_CHARS, `an indented text of ${longest} characters was built`);
  const body = read.text.slice(read.text.indexOf('\n') + 1);
  assert.ok(!body.includes('[cut at'), 'the compact text fits under the cut');
  assert.deepEqual(JSON.parse(body), definition);
  // An ordinary definition is still given indented.
  assert.ok(!(await c.call('create_app', { name: 'counter', definition: counter({ id: 'com.example.other' }), intent: 'Make it' })).isError);
  const plain = await c.call('read_app', { name: 'counter', pointer: '/state' });
  assert.equal(plain.text.slice(plain.text.indexOf('\n') + 1), JSON.stringify(counter()['state'], null, 2));
});

test('a client with no name, a blank one, or the name of the tools is never recorded as the tools, so undo_change never says the tools made its change', async (t) => {
  const cases: [string, string][] = [
    ['', DEFAULT_AUTHOR_ID],
    [' ', DEFAULT_AUTHOR_ID],
    ['authoring-tools', 'client-authoring-tools'],
    ['unnamed-client', 'client-unnamed-client'],
  ];
  assert.equal(TOOLS_AUTHOR.id, 'authoring-tools');
  assert.equal(DEFAULT_AUTHOR_ID, 'unnamed-client');
  for (const [clientName, id] of cases) {
    const c = await connected(t, {}, clientName);
    assert.ok(!(await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' })).isError);
    // The model writes the tools' own words for a difference as its intent.
    const changed = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], intent: OUTSIDE_INTENT });
    assert.ok(!changed.isError, changed.text);
    const entries = readHistoryFile(c.folder, 'counter').entries;
    assert.deepEqual(entries.map((e) => e.by), [{ kind: 'agent', id }, { kind: 'agent', id }], JSON.stringify(clientName));
    const undone = await c.call('undo_change', { name: 'counter' });
    assert.ok(!undone.isError, undone.text);
    assert.ok(undone.text.startsWith(`Took back "${OUTSIDE_INTENT}" (version 1.0.1, by agent ${id}).`), undone.text.slice(0, 600));
    assert.doesNotMatch(undone.text, /recorded by these tools/);
  }
});

test('a history written under the earlier ids still reads, and its last change is still taken back', async (t) => {
  const c = await connected(t);
  assert.ok(!(await c.call('create_app', { name: 'counter', definition: counter(), intent: 'count' })).isError);
  const first = readDefinition(c.folder, 'counter');
  const second = counter({ version: '1.0.1', state: { count: { type: 'integer', initial: 2, description: 'Presses so far.' } } });
  // The person named on a started entry, and an unnamed client recorded under the tools' id.
  const history: History = {
    oadHistory: '0.2',
    id: 'com.example.counter',
    entries: [
      { version: '1.0.0', at: '2026-11-01T00:00:00Z', by: { kind: 'person', id: 'local-user' }, intent: STARTED_INTENT, patch: [{ op: 'add', path: '', value: first }], digest: await digest(first) },
      { version: '1.0.1', at: '2026-11-01T00:00:01Z', by: { kind: 'agent', id: 'authoring-tools' }, intent: 'Start at two', patch: [{ op: 'replace', path: '/state/count/initial', value: 2 }, { op: 'replace', path: '/version', value: '1.0.1' }], digest: await digest(second) },
    ],
  };
  writeFileSync(join(c.folder, 'counter', 'app.oad.json'), JSON.stringify(second, null, 2));
  writeFileSync(join(c.folder, 'counter', 'app.oad.history.json'), JSON.stringify(history));
  const undone = await c.call('undo_change', { name: 'counter' });
  assert.ok(!undone.isError, undone.text);
  assert.ok(undone.text.startsWith('Took back "Start at two" (version 1.0.1, by agent authoring-tools). "counter" is now at version 1.0.0.'), undone.text.slice(0, 400));
  const again = await c.call('undo_change', { name: 'counter' });
  assert.equal(again.isError, true);
  assert.match(again.text, /^There is nothing to take back: "counter" had no history, so one was started from the file as it stood/);
});

test('when what a change does is not worked out, the sentence on the major number is left out after a change that raised it, and otherwise offers one above the version before', async (t) => {
  const c = await connected(t, { explainTimeoutMs: 3000, threadEntry: new URL('./drafts-thread-entry.ts', import.meta.url) });
  assert.ok(!(await c.call('create_app', { name: 'counter', definition: counter({ version: '2.0.0' }), intent: 'count' })).isError);
  const raised = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/description', value: STALLS_WORKED_OUT }, { op: 'replace', path: '/version', value: '3.0.0' }], intent: 'a new major' });
  assert.ok(!raised.isError, raised.text);
  assert.match(raised.text, /could not be worked out/);
  assert.doesNotMatch(raised.text, /raise the major number of the version yourself/);
  const lowered = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/version', value: '2.9.0' }], intent: 'a lower version' });
  assert.ok(!lowered.isError, lowered.text);
  assert.match(lowered.text, /could not be worked out/);
  assert.ok(lowered.text.includes('raise the major number of the version yourself, since the tools could not work that out: change_app with { "op": "replace", "path": "/version", "value": "4.0.0" }.'), lowered.text);
});
