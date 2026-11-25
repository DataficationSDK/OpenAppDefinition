/**
 * Who runs a draft, when two processes of the tools serve one drafts
 * folder: the process that starts a draft's app writes a record of it, and
 * the other, asked to open the same app, answers with that app's address
 * instead of starting a second one, which the draft's data would refuse.
 * Two starts at the same moment give one running app. A record is believed
 * only when it proves itself; every other one is no record.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { MAX_RECORD_BYTES, OwnerRecords, RECORD_FILE, recordOf } from '../src/server-owner.ts';
import type { RunRecord } from '../src/server-owner.ts';
import { counter, tempRoot } from './drafts-fixtures.ts';
import { addressIn } from './server-helpers.ts';
import { createDraft, inThisProcess, serverProcess } from './server-owner-helpers.ts';

const recordPath = (folder: string, name: string): string => join(folder, name, '.oad', RECORD_FILE);

test('an app one process runs is opened by the other at the same address, and nothing refuses it', async (t) => {
  const { drafts } = tempRoot(t);
  const m = await serverProcess(t, drafts);
  const u = await serverProcess(t, drafts);
  const created = await m.call('create_app', { name: 'counter', definition: counter(), intent: 'Count presses' });
  assert.equal(created.isError, false, created.text);
  const address = addressIn(created.text);
  const st = statSync(recordPath(drafts, 'counter'));
  assert.equal(st.mode & 0o777, 0o600);

  const opened = await u.call('open_app', { name: 'counter' });
  assert.equal(opened.isError, false, opened.text);
  assert.doesNotMatch(opened.text, /in use by another process/);
  assert.equal(addressIn(opened.text), address);
  assert.match(opened.text, /"counter" runs at /);
  assert.doesNotMatch(opened.text, /was started/);
  // Nothing of the chat's address reaches the model.
  const record = recordOf(JSON.parse(readFileSync(recordPath(drafts, 'counter'), 'utf8')))!;
  assert.equal(record.pid, m.pid);
  assert.ok(!created.text.includes(record.chat) && !opened.text.includes(record.chat));
  assert.ok(!m.stderr().includes(record.chat) && !u.stderr().includes(record.chat));
});

test('two processes that start one draft at the same moment give one running app, and neither is refused', async (t) => {
  const { drafts } = tempRoot(t);
  // The draft is made here and runs nowhere.
  const here = await inThisProcess(t, drafts);
  await createDraft(here.drafts, 'counter', counter());
  const a = await serverProcess(t, drafts);
  const b = await serverProcess(t, drafts);
  const [ra, rb] = await Promise.all([a.call('open_app', { name: 'counter' }), b.call('open_app', { name: 'counter' })]);
  assert.equal(ra.isError, false, ra.text);
  assert.equal(rb.isError, false, rb.text);
  assert.equal(addressIn(ra.text), addressIn(rb.text));
  const starts = [ra.text, rb.text].filter((x) => /was started/.test(x));
  assert.equal(starts.length, 1, `${ra.text}\n---\n${rb.text}`);
  assert.equal(await here.runs.where('counter'), 'elsewhere');
});

/** A record as a process would write it, with `over` in place of its fields. */
function record(over: Partial<RunRecord>): RunRecord {
  const token = 'A'.repeat(43);
  return {
    pid: process.pid,
    started: new Date().toISOString(),
    browser: `http://127.0.0.1:1/${token}/`,
    chat: `http://127.0.0.1:1/${'B'.repeat(43)}/`,
    mark: 'M'.repeat(43),
    run: 1,
    version: '1.0.0',
    runs: { definition: 'a'.repeat(64), sample: null },
    seen: { definition: 'a'.repeat(64), sample: null },
    ...over,
  };
}

/** A pid that was alive and is no more. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
  const pid = child.pid!;
  await new Promise((r) => child.once('exit', r));
  return pid;
}

test('a record is believed only when it proves itself: a dead pid, a live pid of another program, an address that is not loopback or where nothing or something else answers, a file cut short or too large are no record', async (t) => {
  const { drafts } = tempRoot(t);
  const here = await inThisProcess(t, drafts);
  await createDraft(here.drafts, 'counter', counter());
  mkdirSync(join(drafts, 'counter', '.oad'), { recursive: true, mode: 0o700 });
  const write = (text: string | Buffer): void => writeFileSync(recordPath(drafts, 'counter'), text, { mode: 0o600 });

  // A program of another kind, alive the whole test, and a server that answers anything with 200 and no mark.
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  const answersAll = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('hello');
  });
  await new Promise<void>((r) => answersAll.listen(0, '127.0.0.1', () => r()));
  t.after(() => answersAll.close());
  const port = (answersAll.address() as AddressInfo).port;
  // A port where nothing answers.
  const closed = createServer();
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', () => r()));
  const freePort = (closed.address() as AddressInfo).port;
  await new Promise<void>((r) => closed.close(() => r()));

  const dead = await deadPid();
  const at = (p: number, token: string): string => `http://127.0.0.1:${p}/${token.repeat(43)}/`;
  const cases: [string, string | Buffer][] = [
    ['a dead pid', JSON.stringify(record({ pid: dead, browser: at(port, 'A'), chat: at(port, 'B') }))],
    ['a live pid of another program, at an address that answers without the mark', JSON.stringify(record({ pid: other.pid!, browser: at(port, 'A'), chat: at(port, 'B') }))],
    ['an address that is not loopback', JSON.stringify(record({ pid: other.pid!, browser: `http://localhost:${port}/${'A'.repeat(43)}/`, chat: `http://localhost:${port}/${'B'.repeat(43)}/` }))],
    ['an address of another machine', JSON.stringify(record({ pid: other.pid!, browser: `http://10.0.0.1:${port}/${'A'.repeat(43)}/`, chat: `http://10.0.0.1:${port}/${'B'.repeat(43)}/` }))],
    ['an address nothing answers at', JSON.stringify(record({ pid: other.pid!, browser: at(freePort, 'A'), chat: at(freePort, 'B') }))],
    ['a file cut short', JSON.stringify(record({ pid: other.pid!, browser: at(port, 'A'), chat: at(port, 'B') })).slice(0, 120)],
    ['a file of 10 MiB', Buffer.alloc(10 * 1024 * 1024, 0x20)],
    ['a record of another shape', JSON.stringify({ ...record({ pid: other.pid! }), extra: true })],
  ];
  for (const [what, text] of cases) {
    write(text);
    assert.equal(await here.runs.where('counter'), 'nowhere', what);
  }
  assert.ok(MAX_RECORD_BYTES < 10 * 1024 * 1024);

  // A reused pid: the pid of a live program, and the address of a real app of this draft's kind that runs, under a mark that is not its own.
  await createDraft(here.drafts, 'other', counter({ id: 'com.example.other' }));
  const real = await here.drafts.exclusive('other', () => here.runs.open('other'));
  assert.ok(real.ok);
  const realRecord = await new OwnerRecords(here.drafts).read('other');
  assert.ok(realRecord !== undefined);
  write(JSON.stringify({ ...realRecord, pid: other.pid!, mark: 'Z'.repeat(43) }));
  assert.equal(await here.runs.where('counter'), 'nowhere', 'a live pid whose address does not prove the mark');
  // With its own mark the same record is believed: the proof is the mark at the address, with a live pid.
  write(JSON.stringify({ ...realRecord, pid: other.pid! }));
  assert.equal(await here.runs.where('counter'), 'elsewhere');

  // A stale record is replaced by the next start, here.
  write(JSON.stringify(record({ pid: dead, browser: at(port, 'A'), chat: at(port, 'B') })));
  const opened = await here.drafts.exclusive('counter', () => here.runs.open('counter'));
  assert.ok(opened.ok, opened.ok ? '' : opened.message);
  assert.equal(opened.started, true);
  const mine = await new OwnerRecords(here.drafts).read('counter');
  assert.equal(mine?.pid, process.pid);
  assert.equal(await here.runs.where('counter'), 'here');
});
