/**
 * Running drafts through the tools: a replacement the host refuses leaves
 * the version before running, and the author recorded is the client's name
 * from the protocol, cleaned.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pageDataAt } from '../../host/test/helpers.ts';
import { counter, readDefinition, readHistoryFile } from './drafts-fixtures.ts';
import { addressIn, connected } from './server-helpers.ts';

test('when the host refuses to start a change in place, the version before keeps running and the files keep the change', async (t) => {
  const c = await connected(t);
  const url = addressIn((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'x' })).text);
  // Another app id cannot be started in place of the running one. The tools never change an id, so the file is given one outside them.
  writeFileSync(join(c.folder, 'counter', 'app.oad.json'), JSON.stringify(counter({ id: 'com.example.tally' }), null, 2));
  const changed = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'A new name' });
  assert.equal(changed.isError, false, changed.text);
  assert.match(changed.text, /The open page: the host did not start the new version, in its words: /);
  assert.match(changed.text, /The version before keeps running at the same address, and the app's files keep the change\./);
  assert.doesNotMatch(changed.text, new RegExp(new URL(url).pathname.split('/')[1]!), 'the token is not repeated');
  assert.equal((await pageDataAt(url))?.['name'], 'Counter');
  assert.equal(readDefinition(c.folder, 'counter')['id'], 'com.example.tally');
  const opened = await c.call('open_app', { name: 'counter' });
  assert.equal(addressIn(opened.text), url);
  assert.match(opened.text, /This address serves the version that ran before: the host did not start the definition as it is now/);
});

test('the author recorded is the client\'s name, cleaned and cut to 64 characters, or unnamed-client when it gives none', async (t) => {
  const noisy = await connected(t, {}, `\u001b[31mclient\u0007${'x'.repeat(100)}`);
  assert.equal((await noisy.call('create_app', { name: 'counter', definition: counter(), intent: 'x' })).isError, false);
  const id = readHistoryFile(noisy.folder, 'counter').entries[0]!.by.id;
  assert.ok(id.length <= 64, id);
  assert.match(id, /^client x+/);
  const silent = await connected(t, {}, '');
  assert.equal((await silent.call('create_app', { name: 'counter', definition: counter(), intent: 'x' })).isError, false);
  assert.deepEqual(readHistoryFile(silent.folder, 'counter').entries[0]!.by, { kind: 'agent', id: 'unnamed-client' });
});

test('read_app cuts a long definition at 200000 characters and says how to read a part, and escapes what a terminal would act on', async (t) => {
  const c = await connected(t);
  const long = counter({ meta: { name: `Counter${String.fromCodePoint(0x202e)}`, description: 'd'.repeat(250_000) } });
  assert.equal((await c.call('create_app', { name: 'counter', definition: long, intent: 'x' })).isError, false);
  const read = await c.call('read_app', { name: 'counter' });
  assert.ok(read.text.length < 200_200, String(read.text.length));
  assert.match(read.text, /\n\[cut at 200000 characters; read a part of it with pointer, such as "\/surfaces\/visual\/views"\]$/);
  const name = await c.call('read_app', { name: 'counter', pointer: '/meta/name' });
  assert.equal(name.text, '"counter", version 1.0.0, at /meta/name:\n"Counter\\u202e"');
});
