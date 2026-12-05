/**
 * What no input of the tool server can do: name a file outside the drafts
 * folder, pass a bound, slip in a field the tool does not take, or answer a
 * permission for the person. A widening change is applied and named for the
 * person; a permission is left to the app's page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HeadlessPage } from '../../host/test/helpers.ts';
import { INPUT_SCHEMAS } from '../src/server-input.ts';
import { ADD_PERMISSION, counter, listing, readHistoryFile } from './drafts-fixtures.ts';
import { addressIn, connected, spyOnFiles } from './server-helpers.ts';

const MARKER = 'OUTSIDE-SECRET-5531';
const NAMED_TOOLS = ['create_app', 'change_app', 'look_at_app', 'read_app', 'open_app', 'undo_change'] as const;

function argsFor(tool: (typeof NAMED_TOOLS)[number], name: unknown): Record<string, unknown> {
  switch (tool) {
    case 'create_app':
      return { name, definition: counter(), intent: 'x' };
    case 'change_app':
      return { name, patch: [{ op: 'replace', path: '/version', value: '9.9.9' }], intent: 'x' };
    default:
      return { name };
  }
}

test('every hostile name is refused by every tool before anything touches the disk', async (t) => {
  const c = await connected(t);
  const names: unknown[] = ['..', '.', '/etc/passwd', '/tmp', 'a/b', '../outside', 'a.b', 'Counter', 'a'.repeat(41), '', 'catalogs', ' x', 7, null, ['a']];
  const spy = spyOnFiles();
  try {
    for (const tool of NAMED_TOOLS) {
      for (const name of names) {
        const r = await c.call(tool, argsFor(tool, name));
        assert.equal(r.isError, true, `${tool} took ${JSON.stringify(name)}: ${r.text}`);
        assert.match(r.text, /name/);
      }
    }
  } finally {
    spy.restore();
  }
  assert.deepEqual(spy.paths, [], 'a file was touched for a hostile name');
  assert.deepEqual(listing(c.folder), []);
});

test('a draft that is a symbolic link to a folder outside is never opened, by any tool', async (t) => {
  const c = await connected(t);
  const outside = join(c.root, 'outside');
  mkdirSync(outside);
  // A definition that says oad 0.2 and would show its value in a diagnostic, were it ever checked.
  writeFileSync(join(outside, 'app.oad.json'), JSON.stringify({ ...counter(), meta: { name: MARKER, description: MARKER }, actions: { add: { description: 'x', confirm: MARKER, steps: [] } } }));
  writeFileSync(join(outside, 'sample-data.json'), JSON.stringify({ secret: MARKER }));
  symlinkSync(outside, join(c.folder, 'linked'));
  const spy = spyOnFiles();
  const results: string[] = [];
  try {
    for (const tool of NAMED_TOOLS) {
      const r = await c.call(tool, argsFor(tool, 'linked'));
      assert.equal(r.isError, true, `${tool}: ${r.text}`);
      results.push(r.text);
    }
    results.push((await c.call('list_apps')).text);
  } finally {
    spy.restore();
  }
  for (const text of results) assert.doesNotMatch(text, new RegExp(MARKER));
  assert.match(results[2]!, /The folder of "linked" is a symbolic link, and the tools do not follow links/);
  const strays = spy.paths.filter((p) => !(p === c.folder || p.startsWith(`${c.folder}/`)));
  assert.deepEqual(strays, [], 'a path outside the drafts folder was touched');
  assert.ok(spy.paths.length > 0, 'the spy saw the server look at the drafts folder');
  assert.ok(!spy.paths.some((p) => p.startsWith(`${c.folder}/linked/`)), 'a path through the link was touched');
});

test('every input is bounded and every unknown field refused before anything is done', async (t) => {
  const c = await connected(t);
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['create_app', { name: 'a', definition: counter(), intent: 'x'.repeat(2001) }, /intent is 2001 characters long; it is at most 2000/],
    ['create_app', { name: 'a', definition: { ...counter(), pad: 'x'.repeat(2_621_440) }, intent: 'x' }, /definition is 2\.6 MB as JSON, more than the 2\.5 MB a draft holds/],
    ['create_app', { name: 'a', definition: counter(), sample: { pad: 'x'.repeat(1024 * 1024) }, intent: 'x' }, /sample is 1\.1 MB as JSON, more than the 1 MB a draft holds/],
    ['create_app', { name: 'a', definition: [], intent: 'x' }, /definition must be a JSON object/],
    ['create_app', { name: 'a', definition: counter(), intent: 'x', approved: true }, /does not take the field "approved"/],
    ['create_app', { name: 'a', definition: counter() }, /create_app needs intent/],
    ['change_app', { name: 'a', patch: Array.from({ length: 201 }, () => ({ op: 'test', path: '/oad', value: '0.2' })), intent: 'x' }, /has 201 operations/],
    ['change_app', { name: 'a', patch: [{ op: 'add', path: '/x', value: 1, approvedBy: 'me' }], intent: 'x' }, /has a member approvedBy it does not take/],
    ['change_app', { name: 'a', patch: [], intent: 'x', consent: true }, /does not take the field "consent"/],
    ['look_at_app', { name: 'a', acts: Array.from({ length: 101 }, () => ({ back: true })) }, /acts lists 101 acts; a look does at most 100 \(the setting maxActs is 100/],
    ['look_at_app', { name: 'a', acts: [{ press: 'x'.repeat(501) }] }, /act 1: press is 501 characters long; it is at most 500/],
    ['look_at_app', { name: 'a', acts: [{ wait: 'P'.repeat(65) }] }, /act 1: wait is 65 characters long; it is at most 64/],
    ['look_at_app', { name: 'a', acts: [{ press: 'Add', nth: 0 }] }, /nth must be a whole number from 1 to 10000/],
    ['look_at_app', { name: 'a', acts: [{ press: 'Add', also: 1 }] }, /act 1 must be one of .* with no other fields/],
    ['look_at_app', { name: 'a', acts: [{ set: 'Amount', value: 'v'.repeat(70000) }] }, /the value is larger than 65536 characters/],
    ['look_at_app', { name: 'a', acts: [{ answer: 'maybe' }] }, /answer must be "yes" or "no"/],
    ['look_at_app', { name: 'a', people: Array.from({ length: 65 }, (_, i) => ({ id: `p${i}` })) }, /people must list from 1 to 64 people/],
    ['look_at_app', { name: 'a', people: [{ id: 'olu', approve: true }] }, /person 1 must be \{ "id", "name"\?, "roles"\?, "languages"\? \}/],
    ['look_at_app', { name: 'a', decline: Array.from({ length: 101 }, () => 'k') }, /decline is a list of at most 100 request keys/],
    ['look_at_app', { name: 'a', as: 'x'.repeat(201) }, /as is 201 characters long; it is at most 200/],
    ['look_at_app', { name: 'a', now: '2026-01-01T00:00:00Z' }, /does not take the field "now"/],
    ['read_app', { name: 'a', pointer: '/'.repeat(2001) }, /pointer is 2001 characters long; it is at most 2000/],
    ['guide', { topic: 't'.repeat(65) }, /topic is 65 characters long; it is at most 64/],
    ['list_apps', { all: true }, /list_apps does not take the field "all"\. It takes no fields\./],
    ['open_app', { name: 'a', port: 80 }, /does not take the field "port"/],
  ];
  for (const [tool, args, expected] of cases) {
    const r = await c.call(tool, args);
    assert.equal(r.isError, true, `${tool} ${JSON.stringify(args).slice(0, 80)}: ${r.text.slice(0, 200)}`);
    assert.match(r.text, expected, `${tool}: ${r.text.slice(0, 300)}`);
  }
  assert.deepEqual(listing(c.folder), []);
  // A patch that does not apply, through the tool.
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'x' })).isError, false);
  const bad = await c.call('change_app', { name: 'counter', patch: [{ op: 'remove', path: '/nothing' }], intent: 'x' });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /^The patch was not applied: operation 0 \(remove \/nothing\) failed: /);
  const unknownTool = await c.call('approve_permission', { name: 'counter' });
  assert.equal(unknownTool.isError, true);
  assert.match(unknownTool.text, /There is no tool "approve_permission"/);
});

/** Every property name in a schema, at any depth. */
function propertyNames(schema: unknown, out: string[] = []): string[] {
  if (schema === null || typeof schema !== 'object') return out;
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'properties' && v !== null && typeof v === 'object') out.push(...Object.keys(v));
    propertyNames(v, out);
  }
  return out;
}

test('a widening change is named for the person, and a new permission is left to the page: the app is not open until its owner answers', async (t) => {
  const c = await connected(t);
  // No tool takes a word from the model that the person agreed.
  const names = propertyNames(INPUT_SCHEMAS);
  assert.deepEqual(names.filter((n) => /approv|consent|agree|allow|grant|permi/i.test(n)), []);

  const created = await c.call('create_app', { name: 'counter', definition: counter(), intent: 'Count presses' });
  const url = addressIn(created.text);
  const before = await HeadlessPage.open(url);
  t.after(() => before.close());
  await before.ready();

  const changed = await c.call('change_app', { name: 'counter', patch: ADD_PERMISSION, intent: 'Show the forecast' });
  assert.equal(changed.isError, false, changed.text);
  assert.match(changed.text, /\nTell the person:\n- WIDER: /);
  assert.match(changed.text, /The app's page asks the person about this when it needs it; only the person can allow it\./);
  assert.match(changed.text, /recorded who made the change and why, and not that anyone agreed to it/);
  const entry = readHistoryFile(c.folder, 'counter').entries[1]!;
  assert.deepEqual(entry.by, { kind: 'agent', id: 'test-client' });
  assert.equal(entry.intent, 'Show the forecast');
  assert.equal(entry.approvedBy, undefined);

  const page = await HeadlessPage.open(url);
  t.after(() => page.close());
  const asked = await page.nextRequest('approve', 20_000);
  assert.notEqual(page.status?.['state'], 'ready');
  const keys = (asked['requests'] as { key: string }[]).map((r) => r.key);
  assert.ok(keys.includes('readForecast'), JSON.stringify(keys));
  // Looking at the app, reading it and listing it answer nothing.
  await c.call('look_at_app', { name: 'counter' });
  await c.call('read_app', { name: 'counter' });
  await c.call('open_app', { name: 'counter' });
  assert.notEqual(page.status?.['state'], 'ready');
  assert.equal(page.open('approve').length, 1);
  const answer: Record<string, unknown> = {};
  for (const k of keys) answer[k] = {};
  assert.equal(await page.answer(asked['id'], answer), 204);
  await page.ready();
});
