/**
 * Running drafts through the tools: a replacement the host refuses leaves
 * the version before running, the author recorded is the client's name
 * from the protocol, cleaned, and the bound a server is given for a start's
 * checks is the one its store times them by. When a start needs room, an
 * app the person uses only in its browser page counts as used.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HeadlessPage, nodes, pageDataAt } from '../../host/test/helpers.ts';
import { threads } from '../src/drafts.ts';
import { AGENT, counter, readDefinition, readHistoryFile, tempRoot } from './drafts-fixtures.ts';
import { SLOW_EVERY_TIME } from './drafts-thread-entry.ts';
import { createDraft, inThisProcess } from './server-owner-helpers.ts';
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
  assert.match(opened.text, /This address serves the version that ran before, with the definition and sample data it started with: the host did not start the app as its files are now/);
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

test('the bound a server is given for a start\'s checks is its store\'s too: a first time at the bound is kept and the version started, and one over it is taken once more in its thread and held back by the second', async (t) => {
  const entry = new URL('./drafts-thread-entry.ts', import.meta.url);
  // The stand-in says the checks took 7000 ms plus the number of jobs its thread has run, this one included.
  for (const [bound, started, kept] of [
    [7001, true, 7001],
    [7000, false, 7002],
  ] as const) {
    const c = await connected(t, { threadEntry: entry, maxStartCheckMs: bound });
    assert.ok((await c.served.drafts.createDraft({ name: 'slow', definition: counter({ meta: { name: 'Slow', description: SLOW_EVERY_TIME } }), intent: 'x', by: AGENT })).ok);
    // Every thread ended, so that the timing is the first job of a new one.
    threads.endIdle();
    while (threads.alive > 0) await new Promise((r) => setTimeout(r, 5));
    const opened = await c.call('open_app', { name: 'slow' });
    assert.equal(opened.isError, !started, `${bound}: ${opened.text}`);
    const read = (await c.served.drafts.readDraft('slow')) as { digest: string };
    assert.equal(c.served.drafts.checkTime('slow', read.digest), kept, String(bound));
  }
});

test('of three running apps, the one the person pressed in only in its browser page is not the one closed when a fourth starts', async (t) => {
  const { drafts } = tempRoot(t);
  const h = await inThisProcess(t, drafts, { maxRunning: 3 });
  const urls = new Map<string, string>();
  for (const name of ['first', 'second', 'third', 'fourth']) await createDraft(h.drafts, name, counter({ id: `com.example.${name}` }));
  for (const name of ['first', 'second', 'third']) {
    const opened = await h.drafts.exclusive(name, () => h.runs.open(name));
    assert.ok(opened.ok && opened.started, JSON.stringify(opened));
    urls.set(name, opened.url);
  }
  // The first started, and so used least recently through the tools, is pressed in its browser page.
  const page = await HeadlessPage.open(urls.get('first')!);
  t.after(() => page.close());
  const session = await page.ready();
  await page.treeWhere((tree) => nodes(tree).some((n) => n.props['label'] === 'Add one'));
  const button = nodes(page.tree()).find((n) => n.props['label'] === 'Add one')!;
  assert.deepEqual(await session.event(button.key, 'press', {}), { ok: true });
  const opened = await h.drafts.exclusive('fourth', () => h.runs.open('fourth'));
  assert.ok(opened.ok, JSON.stringify(opened));
  assert.deepEqual(opened.stopped, ['second']);
  assert.deepEqual(h.runs.running().sort(), ['first', 'fourth', 'third']);
});
