/**
 * The authoring tool server through a client: the whole walk from the guide
 * to taking a change back, with the app running at one address throughout,
 * and what the server answers while a draft is busy.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pageDataAt } from '../../host/test/helpers.ts';
import { DESCRIPTIONS, INSTRUCTIONS, MAX_CALLS } from '../src/server.ts';
import { counter, readHistoryFile } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, addressIn, connected, connectedWith, named, statusAt } from './server-helpers.ts';

/** The sentence that tells a model to list the apps first, as the instructions say it. */
const LIST_FIRST = 'Before you write a new app, call list_apps: a name already in use is refused, and the person may already have an app like the one asked for.';

test('the instructions say to list the apps before writing a new one, right after the sentence about guide, whatever the client draws', async (t) => {
  assert.ok(INSTRUCTIONS.includes(`a whole example close to what the person asked for is the fastest start. ${LIST_FIRST} Write the smallest app`), INSTRUCTIONS);
  // A client that draws no screens, one that does, and a server with screens turned off all read the same instructions.
  for (const c of [await connected(t), await connectedWith(t, DRAWS_SCREENS), await connected(t, { screen: false })]) assert.equal(c.client.getInstructions(), INSTRUCTIONS);
  // What the sentence promises: list_apps names the apps, and a name in use is refused.
  const c = await connected(t);
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'Count presses' })).isError, false);
  assert.match((await c.call('list_apps')).text, /counter/);
  const again = await c.call('create_app', { name: 'counter', definition: counter(), intent: 'Count presses' });
  assert.equal(again.isError, true);
});

test('the whole walk: guide, create, the page, change, the same page with the new version, look, read, list, undo', async (t) => {
  const c = await connected(t);
  assert.equal(c.client.getInstructions(), INSTRUCTIONS);
  // The person is told what create_app's result asks first, before any checking: for this client, the address.
  assert.match(INSTRUCTIONS, /After create_app succeeds, tell the person at once what its result asks you to tell them, before you check or improve anything; go on checking after that\./);
  const { tools } = await c.client.listTools();
  assert.deepEqual(tools.map((x) => x.name), ['guide', 'create_app', 'import_app', 'change_app', 'add_asset', 'look_at_app', 'read_app', 'open_app', 'list_apps', 'undo_change', 'read_use_report', 'unpack_app']);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    assert.equal(tool.description, DESCRIPTIONS[tool.name as keyof typeof DESCRIPTIONS]);
  }

  const start = await c.call('guide');
  assert.equal(start.isError, false);
  assert.match(start.text, /Topics, read one with \{ "topic": "<id>" \}:\n- start: /);
  assert.match(start.text, /\n- water: Water today\. Counts the glasses/);
  assert.match(start.text, /read one with \{ "example": "<name>" \}/);

  const created = await c.call('create_app', { name: 'counter', definition: counter(), intent: 'Count my presses' });
  assert.equal(created.isError, false, created.text);
  assert.match(created.text, /^Created "counter": Counter, version 1\.0\.0\./);
  assert.match(created.text, /The app asks for no permissions\./);
  assert.match(created.text, /First screen:\n/);
  const url = addressIn(created.text);
  assert.match(created.text, /\nAddress for the person: http:\/\/\S+\nGive the person this address now, before you check or improve anything: they open it in their browser, and the page updates by itself after each change\. It works while this server runs\.\n/);
  assert.deepEqual(readHistoryFile(c.folder, 'counter').entries[0]!.by, { kind: 'agent', id: 'test-client' });
  const first = await pageDataAt(url);
  assert.equal(first?.['name'], 'Counter');
  assert.equal(first?.['run'], 1);

  const changed = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally' });
  assert.equal(changed.isError, false, changed.text);
  assert.match(changed.text, /^Changed "counter" to version 1\.0\.1, raised by itself from 1\.0\.0/);
  assert.match(changed.text, /The change in plain words:\n/);
  assert.match(changed.text, /Nothing in this change widens what the app may do\./);
  assert.match(changed.text, /a page that is open loads it by itself, at the same address/);
  assert.doesNotMatch(changed.text, /http:\/\//);
  const second = await pageDataAt(url);
  assert.equal(second?.['name'], 'Tally');
  assert.equal(second?.['run'], 2);

  const looked = await c.call('look_at_app', { name: 'counter', acts: [{ press: 'Add one' }, { press: 'Add one' }] });
  assert.equal(looked.isError, false, looked.text);
  assert.match(looked.text, /^app com\.example\.counter 1\.0\.1 "Tally"/);
  assert.match(looked.text, /Count 2/);

  const read = await c.call('read_app', { name: 'counter' });
  assert.match(read.text, /^"counter", version 1\.0\.1:\n\{\n {2}"oad": "0\.2"/);
  const part = await c.call('read_app', { name: 'counter', pointer: '/meta' });
  assert.equal(part.text, '"counter", version 1.0.1, at /meta:\n{\n  "name": "Tally",\n  "description": "Counts presses."\n}');
  assert.equal((await c.call('read_app', { name: 'counter', pointer: '/nothing' })).isError, true);

  assert.equal((await c.call('list_apps')).text, 'counter: "Tally", version 1.0.1, running');

  const undone = await c.call('undo_change', { name: 'counter' });
  assert.equal(undone.isError, false, undone.text);
  assert.match(undone.text, /^Took back "Call it Tally" \(version 1\.0\.1, by agent test-client\)\. "counter" is now at version 1\.0\.0\./);
  const third = await pageDataAt(url);
  assert.equal(third?.['name'], 'Counter');
  assert.equal(third?.['run'], 3);

  const opened = await c.call('open_app', { name: 'counter' });
  assert.equal(addressIn(opened.text), url);
  assert.match(opened.text, /^"counter" runs at /);
});

test('the guide gives a topic, a whole example with its sample, and refuses what it does not have', async (t) => {
  const c = await connected(t);
  const topic = await c.call('guide', { topic: 'state' });
  assert.equal(topic.isError, false);
  assert.match(topic.text, /^# State/);
  const example = await c.call('guide', { example: 'weather' });
  assert.equal(example.isError, false);
  assert.match(example.text, /^Example "weather": [^\n]+\n\{\n {2}"oad": "0\.2"/);
  assert.match(example.text, /\nThe sample document of "weather"\. It is saved as sample-data\.json beside the definition; pass it as sample to create_app\.\n\{/);
  const plain = await c.call('guide', { example: 'water' });
  assert.doesNotMatch(plain.text, /The sample document/);
  JSON.parse(plain.text.slice(plain.text.indexOf('\n') + 1));
  const unknownTopic = await c.call('guide', { topic: 'nope' });
  assert.equal(unknownTopic.isError, true);
  assert.match(unknownTopic.text, /There is no guide topic "nope"\. The topics are: start, state, /);
  const unknownExample = await c.call('guide', { example: 'nope' });
  assert.equal(unknownExample.isError, true);
  assert.match(unknownExample.text, /There is no example named "nope"\. The examples are: water, /);
  const both = await c.call('guide', { topic: 'state', example: 'water' });
  assert.equal(both.isError, true);
  assert.match(both.text, /a topic or an example, not both/);
});

test('a call waits while its draft is busy, the server answers others meanwhile, and a ninth call at once is refused', async (t) => {
  const c = await connected(t);
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'x' })).isError, false);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let entered!: () => void;
  const held = new Promise<void>((r) => (entered = r));
  // The test holds the draft as an operation of the server would.
  const holding = c.served.drafts.exclusive('counter', async () => {
    entered();
    await gate;
  });
  await held;
  let settled = 0;
  const waiting = Array.from({ length: MAX_CALLS }, () =>
    c.call('read_app', { name: 'counter', pointer: '/version' }).then((r) => {
      settled++;
      return r;
    }),
  );
  // Other calls are answered while those wait; once all eight are under way, a ninth is refused.
  let refused: { text: string; isError: boolean } | undefined;
  for (let i = 0; i < 2000 && refused === undefined; i++) {
    const r = await c.call('list_apps');
    if (r.isError) refused = r;
    else {
      assert.equal(r.text, 'counter: "Counter", version 1.0.0, running');
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  assert.ok(refused !== undefined, 'the ninth call was never refused');
  assert.match(refused.text, /working on 8 calls already\. Try this one again in a moment\./);
  assert.equal(settled, 0, 'a call on the busy draft did not wait');
  release();
  await holding;
  const results = await Promise.all(waiting);
  for (const r of results) assert.equal(r.text, '"counter", version 1.0.0, at /version:\n"1.0.0"');
  assert.equal((await c.call('list_apps')).isError, false);
});

test('at most three drafts run: opening a fourth closes the one used least recently', async (t) => {
  const c = await connected(t);
  const urls: string[] = [];
  const texts: string[] = [];
  for (const id of ['one', 'two', 'three', 'four']) {
    const r = await c.call('create_app', { name: id, definition: named(id), intent: 'x' });
    assert.equal(r.isError, false, r.text);
    urls.push(addressIn(r.text));
    texts.push(r.text);
  }
  // The fourth says which app it stopped, and how to start it again; the others stopped none.
  assert.match(texts[3]!, /\n"one" was stopped to make room, since at most 3 apps run at once: its page no longer answers, and open_app starts it again\.\n/);
  for (const earlier of texts.slice(0, 3)) assert.doesNotMatch(earlier, /stopped to make room/);
  assert.equal(await statusAt(urls[0]!), 0, 'the first is no longer listening');
  assert.equal(await statusAt(urls[3]!), 200);
  assert.deepEqual((await c.call('list_apps')).text.split('\n'), ['four: "four", version 1.0.0, running', 'one: "one", version 1.0.0, not running in this server', 'three: "three", version 1.0.0, running', 'two: "two", version 1.0.0, running']);
  // Opening the first again closes the second, now the one used least recently, and gives the first a new address.
  const again = await c.call('open_app', { name: 'one' });
  assert.match(again.text, /^"one" was started and runs at /);
  assert.match(again.text, /\n"two" was stopped to make room, since at most 3 apps run at once: its page no longer answers, and open_app starts it again\.$/);
  assert.match(DESCRIPTIONS.create_app, /At most three apps run at once: starting a fourth stops the one used least recently, and the result names it; open_app starts it again\./);
  assert.notEqual(addressIn(again.text), urls[0]);
  assert.equal(await statusAt(urls[1]!), 0);
});

test('a file edited by hand between two changes, and a history that cannot be read, through the tools', async (t) => {
  const c = await connected(t);
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'x' })).isError, false);
  const file = join(c.folder, 'counter', 'app.oad.json');
  const edited = { ...counter(), meta: { name: 'By hand', description: 'Counts presses.' } };
  writeFileSync(file, JSON.stringify(edited));
  const changed = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 2 }], intent: 'Start at two' });
  assert.equal(changed.isError, false, changed.text);
  assert.match(changed.text, /The file differed from the end of its history: it was changed outside these tools, or an earlier change was not finished\. The difference is recorded in the history before this change, so that the history is whole\./);
  assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { meta: { name: string } }).meta.name, 'By hand');
  writeFileSync(join(c.folder, 'counter', 'app.oad.history.json'), '[]');
  const again = await c.call('change_app', { name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 3 }], intent: 'Start at three' });
  assert.equal(again.isError, false, again.text);
  assert.match(again.text, /The history could not be read \(it is not an object\); it is kept aside, and a new one started/);
});

test('taking back a file edited by hand says the tools recorded the difference and who made it is not known, and never names the person', async (t) => {
  const c = await connected(t);
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'x' })).isError, false);
  writeFileSync(join(c.folder, 'counter', 'app.oad.json'), JSON.stringify({ ...counter(), meta: { name: 'By hand', description: 'Counts presses.' } }));
  const undone = await c.call('undo_change', { name: 'counter' });
  assert.equal(undone.isError, false, undone.text);
  assert.ok(undone.text.startsWith('Took back "The file differed from the end of its history, and these tools recorded the difference so that the history is whole. Who made it is not known: it was changed outside these tools, or by a change that was not finished" (version 1.0.0, recorded by these tools; who made it is not known). "counter" is now at version 1.0.0.\n'), undone.text);
  assert.doesNotMatch(undone.text, /by person|local-user/);
  assert.equal((JSON.parse(readFileSync(join(c.folder, 'counter', 'app.oad.json'), 'utf8')) as { meta: { name: string } }).meta.name, 'Counter');
});

test('closing the server closes every app it runs, and refuses what comes after', async (t) => {
  const c = await connected(t);
  const one = addressIn((await c.call('create_app', { name: 'one', definition: named('one'), intent: 'x' })).text);
  const two = addressIn((await c.call('create_app', { name: 'two', definition: named('two'), intent: 'x' })).text);
  assert.equal(await statusAt(one), 200);
  await c.served.close();
  await c.served.closed;
  assert.equal(await statusAt(one), 0);
  assert.equal(await statusAt(two), 0);
});
