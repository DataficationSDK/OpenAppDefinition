/**
 * The road with two processes on one drafts folder: a server of the tools
 * in a process of its own runs the app, and this process, which does not,
 * is the chat's page of the owner. A press through the road reaches the
 * app there and is seen by a browser page and kept on disk; a change written
 * here is started there in place, or held back; and when the process that
 * runs the app ends or is killed, the app is started here with every value
 * the person entered. A copy of a running draft's folder, which takes the
 * draft's record along, is never taken for the draft it was copied from.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RECORD_FILE } from '../src/server-owner.ts';
import { pageLines } from '../src/server-text.ts';
import { AGENT, counter, tempRoot } from './drafts-fixtures.ts';
import { addressIn, statusAt } from './server-helpers.ts';
import { HELLO, browserLink, createDraft, eventually, inThisProcess, press, running, serverProcess, textsOf } from './server-owner-helpers.ts';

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
  // The other process is waited for a bounded time: it started the new version, or had not looked at it yet; it never held it back.
  assert.equal(replaced.state, 'elsewhere');
  assert.equal('held' in replaced, false);
  let after = before;
  // A poll asked while the new version starts may be answered asleep, after it waited its whole bound, on a computer
  // busy enough to make the start slower than that: the new version is waited for.
  await eventually(async () => {
    const a = await u.road.view('counter', { since: -1 });
    if (a.ok && a.state !== 'running') return false;
    after = running(a);
    return after.epoch !== before.epoch;
  }, 'the app to run the new version');
  assert.match(textsOf(after.tree), /Total 0/);
  assert.equal(after.current, true);
  assert.notEqual(after.version, before.version);

  // Another id cannot start in place of the one that runs. The tools never change an id, so the file is written by hand.
  writeFileSync(join(drafts, 'counter', 'app.oad.json'), JSON.stringify(counter({ id: 'com.example.tally', version: '9.0.0' }), null, 2));
  let held = after;
  await eventually(async () => {
    const a = await u.road.view('counter', { since: -1 });
    if (a.ok && a.state !== 'running') return false;
    held = running(a);
    return held.current === false;
  }, 'the new version to be held back');
  assert.equal(held.epoch, after.epoch);
  assert.equal(held.version, after.version);
  const poll = running(await u.road.view('counter', { since: -1, message: HELLO }));
  assert.match(textsOf(poll.tree), /Total 0/);
  // Where the app does not run, the model is told why in the words it gets where it runs, and so is open_app.
  const told = await u.drafts.exclusive('counter', () => u.runs.replace('counter'));
  assert.ok(told.state === 'elsewhere' && told.held !== undefined, JSON.stringify(told));
  assert.equal(told.held.state, 'refused');
  assert.equal(/https?:|127\.0\.0\.1/.test(told.held.words), false, told.held.words);
  assert.deepEqual(pageLines(told, '9.0.0', 'shown'), pageLines({ state: 'refused', words: told.held.words }, '9.0.0', 'shown'));
  assert.match(pageLines(told, '9.0.0')[0]!, /^The open page: the host did not start the new version, in its words: /);
  const opened = await u.drafts.exclusive('counter', () => u.runs.open('counter'));
  assert.ok(opened.ok && opened.current === false, JSON.stringify(opened));
  assert.equal(opened.note, `This address serves the version that ran before, with the definition and sample data it started with: the host did not start the app as its files are now, in its words: ${told.held.words}`);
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

test("a running draft's folder copied with its record: the process that does not run the app says the copy runs nowhere, and nothing its page does for the copy reaches the original or changes its data", async (t) => {
  const { drafts, m, u, browserUrl } = await twoProcesses(t);
  const hello = running(await u.road.view('counter', { since: -1, message: HELLO }));
  const pressed = running(await u.road.view('counter', { since: hello.revision!, message: press(hello.tree, 'Add one', 1) }));
  assert.match(textsOf(pressed.tree), /Count 1/);
  assert.match(stateOnDisk(drafts, 'counter'), /"count"\],"value":1,/);
  // As Finder's Duplicate or cp -R copy it: the record goes with it, and it proves itself, since it names the original's live app.
  cpSync(join(drafts, 'counter'), join(drafts, 'copy'), { recursive: true });
  assert.ok(existsSync(join(drafts, 'copy', '.oad', RECORD_FILE)));
  const copied = stateOnDisk(drafts, 'copy');
  assert.match(copied, /"count"\],"value":1,/);

  assert.equal(await u.runs.where('copy'), 'nowhere');
  assert.equal(await u.runs.owners.live('copy'), undefined);
  assert.equal(await u.runs.locate('copy'), undefined);
  // A poll starts nothing and shows nothing of the original.
  assert.deepEqual(await u.road.view('copy', { since: -1, message: HELLO }), { ok: true, state: 'asleep' });
  // A press the page sends for the copy, with the keys of the original's tree, and one that asks for the app to be started.
  for (const input of [
    { since: hello.revision!, message: press(hello.tree, 'Add one', 2) },
    { since: -1, message: press(hello.tree, 'Add one', 3), start: true },
    { since: -1, message: HELLO, start: true },
  ]) {
    const r = await u.road.view('copy', input);
    // The frame of the copy shows no app it did not start for the copy: the only one running is the original.
    assert.ok(!(r.ok && r.state === 'running' && r.started !== true), `the copy's frame shows the original: ${JSON.stringify(r).slice(0, 300)}`);
  }
  const address = await u.road.browserAddress('copy');
  assert.ok(!(address.ok && address.url === browserUrl), JSON.stringify(address));
  // The original's data holds the one press it was sent, the copy's what was copied, and the original still runs where it ran.
  assert.match(stateOnDisk(drafts, 'counter'), /"count"\],"value":1,/);
  assert.equal(stateOnDisk(drafts, 'copy'), copied);
  const still = running(await u.road.view('counter', { since: -1, message: HELLO }));
  assert.match(textsOf(still.tree), /Count 1/);
  assert.equal(await u.runs.where('counter'), 'elsewhere');
  assert.ok(!(await m.call('list_apps')).text.split('\n').some((x) => /^copy:.*another copy of these tools/.test(x)));
});

test("a running draft's folder copied with its record: the model's process, which does not run the app, never tells the model that the copy runs at the original's address", async (t) => {
  const { drafts } = tempRoot(t);
  const u = await inThisProcess(t, drafts);
  await createDraft(u.drafts, 'counter', counter());
  const original = await u.drafts.exclusive('counter', () => u.runs.open('counter'));
  assert.ok(original.ok && original.started);
  cpSync(join(drafts, 'counter'), join(drafts, 'copy'), { recursive: true });
  const m = await serverProcess(t, drafts);
  const opened = await m.call('open_app', { name: 'copy' });
  assert.ok(!opened.text.includes(original.url), opened.text);
  assert.doesNotMatch(opened.text, /"copy" runs at /);
  const listed = (await m.call('list_apps')).text.split('\n');
  assert.ok(listed.some((x) => /^counter:.*running in another copy of these tools/.test(x)), listed.join('\n'));
  assert.ok(!listed.some((x) => /^copy:.*running in another copy of these tools/.test(x)), listed.join('\n'));
});

test('a link to an app another process runs never keeps this process alive: a process whose road was never closed ends by itself once its runs are closed', async (t) => {
  const { drafts } = await twoProcesses(t);
  const child = spawn(process.execPath, [new URL('./app-road-child.ts', import.meta.url).pathname, drafts, 'counter'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => void child.kill('SIGKILL'));
  let out = '';
  child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
  child.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
  const ended = await new Promise<boolean>((resolve) => {
    // Far beyond the few milliseconds it takes: without the link let go, it would live for the link's idle time.
    const timer = setTimeout(() => resolve(false), 60_000);
    child.on('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  assert.equal(ended, true, out);
  assert.equal(out.trim(), 'running');
});
