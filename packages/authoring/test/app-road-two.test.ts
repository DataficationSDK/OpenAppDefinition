/**
 * The road with two processes on one drafts folder: a server of the tools
 * in a process of its own runs the app, and this process, which does not,
 * is the chat's page of the owner. A press through the road reaches the
 * app there and is seen by a browser page and kept on disk; a change written
 * here is started there in place, or held back; and when the process that
 * runs the app ends or is killed, the app is started here with every value
 * the person entered.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RECORD_FILE } from '../src/server-owner.ts';
import { AGENT, counter, tempRoot } from './drafts-fixtures.ts';
import { addressIn, statusAt } from './server-helpers.ts';
import { HELLO, browserLink, eventually, inThisProcess, press, running, serverProcess, textsOf } from './server-owner-helpers.ts';

/** The stored state of a draft's app as it is on disk. */
function stateOnDisk(drafts: string, name: string): string {
  const apps = join(drafts, name, '.oad', 'apps');
  for (const id of readdirSync(apps)) {
    const file = join(apps, id, 'state.json');
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return '';
}

/** A process that runs the counter, and this process with a road to it. */
async function twoProcesses(t: { after(fn: () => void | Promise<void>): void }) {
  const { drafts } = tempRoot(t);
  const m = await serverProcess(t, drafts);
  const created = await m.call('create_app', { name: 'counter', definition: counter(), intent: 'Count presses' });
  assert.equal(created.isError, false, created.text);
  const u = await inThisProcess(t, drafts);
  return { drafts, m, u, browserUrl: addressIn(created.text) };
}

test('the chat page in the process that does not run the app: hello gets the tree, a press changes it, a browser page sees the change, and the data on disk holds it', async (t) => {
  const { drafts, m, u, browserUrl } = await twoProcesses(t);
  const hello = running(await u.road.view('counter', { since: -1, message: HELLO }));
  assert.match(textsOf(hello.tree), /Count 0/);
  assert.equal(u.runs.isRunning('counter'), false);
  assert.equal(await u.runs.where('counter'), 'elsewhere');
  const browser = await browserLink(browserUrl);
  t.after(() => browser.close());
  await eventually(() => /Count 0/.test(textsOf(browser.tree())), 'the browser page to show the app');
  const pressed = running(await u.road.view('counter', { since: hello.revision!, message: press(hello.tree, 'Add one', 1) }));
  assert.equal((pressed.result as { ok: boolean }).ok, true);
  assert.match(textsOf(pressed.tree), /Count 1/);
  // The result came once the change was written.
  assert.match(stateOnDisk(drafts, 'counter'), /"count"\],"value":1,/);
  await eventually(() => /Count 1/.test(textsOf(browser.tree())), 'the browser page to see the press');
  // The two windows keep their own place: the browser's session is its own, its data the same.
  const address = await u.road.browserAddress('counter');
  assert.deepEqual(address, { ok: true, url: browserUrl, started: false });
  assert.ok(!m.stderr().includes((await u.runs.locate('counter'))!.chat));
});

test('a change written by the process that does not run the app is started there in place, with a new epoch and the new tree; a version the host refuses is held back and the version before keeps running', async (t) => {
  const { drafts, u } = await twoProcesses(t);
  const before = running(await u.road.view('counter', { since: -1, message: HELLO }));
  const replaced = await u.drafts.exclusive('counter', async () => {
    const changed = await u.drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/surfaces/visual/views/home/body/children/0/props/value', value: '=`Total ${state.count}`' }], intent: 'Say total', by: AGENT });
    assert.ok(changed.ok, changed.ok ? '' : changed.message);
    return u.runs.replace('counter');
  });
  assert.deepEqual(replaced, { state: 'elsewhere' });
  let after = before;
  await eventually(async () => {
    after = running(await u.road.view('counter', { since: -1 }));
    return after.epoch !== before.epoch;
  }, 'the app to run the new version');
  assert.match(textsOf(after.tree), /Total 0/);
  assert.equal(after.current, true);
  assert.notEqual(after.version, before.version);

  // Another id cannot start in place of the one that runs. The tools never change an id, so the file is written by hand.
  writeFileSync(join(drafts, 'counter', 'app.oad.json'), JSON.stringify(counter({ id: 'com.example.tally', version: '9.0.0' }), null, 2));
  let held = after;
  await eventually(async () => {
    held = running(await u.road.view('counter', { since: -1 }));
    return held.current === false;
  }, 'the new version to be held back');
  assert.equal(held.epoch, after.epoch);
  assert.equal(held.version, after.version);
  const poll = running(await u.road.view('counter', { since: -1, message: HELLO }));
  assert.match(textsOf(poll.tree), /Total 0/);
});

test('the process that runs the app ends cleanly: its record goes, the other process is untouched by its own end, and the app starts here with the values the person entered', async (t) => {
  const { drafts, m, u, browserUrl } = await twoProcesses(t);
  // A third process that only opened the app ends first: nothing happens to the app.
  const other = await serverProcess(t, drafts);
  assert.equal(addressIn((await other.call('open_app', { name: 'counter' })).text), browserUrl);
  other.end();
  await other.exited;
  assert.equal(await statusAt(browserUrl), 200);

  const hello = running(await u.road.view('counter', { since: -1, message: HELLO }));
  running(await u.road.view('counter', { since: hello.revision!, message: press(hello.tree, 'Add one', 1) }));
  m.end();
  assert.equal(await m.exited, 0);
  assert.equal(existsSync(join(drafts, 'counter', '.oad', RECORD_FILE)), false);
  assert.equal(await statusAt(browserUrl), 0);
  // A poll starts nothing.
  assert.deepEqual(await u.road.view('counter', { since: -1 }), { ok: true, state: 'asleep' });
  const taken = running(await u.road.view('counter', { since: -1, message: HELLO, start: true }));
  assert.equal(taken.started, true);
  assert.notEqual(taken.epoch, hello.epoch);
  assert.match(textsOf(taken.tree), /Count 1/);
  const address = await u.road.browserAddress('counter');
  assert.ok(address.ok && address.started === false && address.url !== browserUrl);
});

test('the process that runs the app is killed right after a press was confirmed: its record and lock are seen as stale, and the app starts here with the press kept', async (t) => {
  const { drafts, m, u } = await twoProcesses(t);
  const hello = running(await u.road.view('counter', { since: -1, message: HELLO }));
  const pressed = running(await u.road.view('counter', { since: hello.revision!, message: press(hello.tree, 'Add one', 1) }));
  assert.equal((pressed.result as { ok: boolean }).ok, true);
  m.kill();
  await m.exited;
  assert.equal(existsSync(join(drafts, 'counter', '.oad', RECORD_FILE)), true, 'the record is left');
  assert.match(stateOnDisk(drafts, 'counter'), /"count"\],"value":1,/);
  assert.equal(await u.runs.where('counter'), 'nowhere');
  const taken = running(await u.road.view('counter', { since: -1, message: HELLO, start: true }));
  assert.equal(taken.started, true);
  assert.match(textsOf(taken.tree), /Count 1/);
  assert.equal(await u.runs.where('counter'), 'here');
});
