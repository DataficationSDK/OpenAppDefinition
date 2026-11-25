/**
 * The record of calls for the tools of the app's page: each call a line of
 * its own marked as the page's, with its sizes, the page's own time and
 * where it found its handle, and never the handle, the page key or what a
 * message held;
 * and the polls that sent nothing and got nothing new counted, one line a
 * minute at most and once more as the server closes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CALLS_FILE, CallJournal, IDLE_LINE_MS, IdleCalls } from '../src/server-journal.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, connectedWith } from './server-helpers.ts';
import { HELLO, press } from './server-owner-helpers.ts';
import { handleOf, pageKeyOf, raw, standInPage, todo } from './server-page-fixtures.ts';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;

function lines(folder: string): Record<string, unknown>[] {
  return readFileSync(join(folder, CALLS_FILE), 'utf8')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test('a call of a page\'s tool is a line marked as the page\'s, with its sizes, the page\'s time and where it found its handle; idle polls are one line as the server closes; no line holds the handle or a message', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, recordCalls: true });
  const handle = handleOf(await raw(c.client, 'create_app', { name: 'todo', definition: todo(), intent: 'A to-do list' }));
  const key = await pageKeyOf(c.client);
  const hello = (await raw(c.client, 'app_view', { key, handle, since: -1, message: HELLO, start: true, from: 'content', took: 0 })).structuredContent!;
  const message = press(hello['tree'], 'Add a task', 1);
  const pressed = (await raw(c.client, 'app_view', { key, handle, since: hello['revision'], message, took: 30 })).structuredContent!;
  for (let i = 0; i < 5; i++) await raw(c.client, 'app_view', { key, handle, since: pressed['revision'], took: 7 });
  await raw(c.client, 'app_answer', { key, handle, id: 'not-asked', answer: { secret: 'an answer of the person' } });
  await raw(c.client, 'app_view', { key, handle: 'forged', since: -1 });
  await raw(c.client, 'app_view', { handle, since: -1 });
  await c.served.close();
  const all = lines(c.folder);
  const text = readFileSync(join(c.folder, CALLS_FILE), 'utf8');
  assert.equal(text.includes(handle), false, 'the handle is in the record');
  assert.equal(text.includes(key), false, 'the page key is in the record');
  for (const secret of [message, 'an answer of the person', 'not-asked', 'forged', String(hello['epoch']), 'Buy milk', 'Tasks']) assert.equal(text.includes(secret), false, secret);
  const page = all.filter((l) => l['via'] === 'page');
  assert.deepEqual(
    page.map((l) => [l['tool'], l['app'], l['ok'], l['refused'], l['pageMs'], l['from']]),
    [
      ['app_view', 'todo', true, undefined, 0, 'content'],
      ['app_view', 'todo', true, undefined, 30, undefined],
      // The connection carried calls of the model's tools, so it takes no answer at all.
      ['app_answer', 'todo', false, 'not-here', undefined, undefined],
      ['app_view', undefined, false, 'bad-handle', undefined, undefined],
      // Without the key: refused as a wrong handle is, and the app is not named.
      ['app_view', undefined, false, 'bad-handle', undefined, undefined],
    ],
  );
  for (const l of page) {
    assert.deepEqual(Object.keys(l).filter((k) => !['refused', 'pageMs', 'from', 'app'].includes(k)), ['at', 'pid', 'via', 'tool', 'ms', 'in', 'out', 'data', 'ok']);
    assert.ok(typeof l['ms'] === 'number' && typeof l['in'] === 'number' && (l['in'] as number) > 0 && typeof l['out'] === 'number' && typeof l['data'] === 'number');
  }
  // The five polls that got nothing new are one line, written as the server closed.
  const idle = all.filter((l) => l['event'] === 'idle');
  assert.equal(idle.length, 1);
  assert.deepEqual(Object.keys(idle[0]!), ['at', 'pid', 'event', 'app', 'calls', 'ms']);
  assert.equal(idle[0]!['app'], 'todo');
  assert.equal(idle[0]!['calls'], 5);
  // The model's calls are written as before.
  assert.ok(all.some((l) => l['tool'] === 'create_app' && l['via'] === undefined));
});

test('idle polls are written one line a minute at most for each app, with how many and how long they took together, and nothing when there were none', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { root } = tempRoot(t);
  const journal = new CallJournal(root);
  const idle = new IdleCalls(journal);
  const at = Date.parse('2026-11-24T10:00:00Z');
  for (let i = 0; i < 3; i++) idle.count('todo', at + i * 1000, 4);
  idle.count('other', at, 10);
  await journal.settled();
  assert.throws(() => readFileSync(join(root, CALLS_FILE)), 'nothing is written before the minute is up');
  t.mock.timers.tick(IDLE_LINE_MS);
  await journal.settled();
  assert.deepEqual(lines(root), [
    { at: '2026-11-24T10:00:00.000Z', pid: process.pid, event: 'idle', app: 'todo', calls: 3, ms: 12 },
    { at: '2026-11-24T10:00:00.000Z', pid: process.pid, event: 'idle', app: 'other', calls: 1, ms: 10 },
  ]);
  idle.count('todo', at + 70_000, 5);
  idle.count('todo', at + 80_000, 5);
  t.mock.timers.tick(IDLE_LINE_MS / 2);
  await journal.settled();
  assert.equal(lines(root).length, 2, 'a second line within the minute');
  t.mock.timers.tick(IDLE_LINE_MS / 2);
  await journal.settled();
  assert.deepEqual(lines(root).at(-1), { at: '2026-11-24T10:01:10.000Z', pid: process.pid, event: 'idle', app: 'todo', calls: 2, ms: 10 });
  // A minute with no poll writes nothing; closing with nothing counted writes nothing.
  t.mock.timers.tick(IDLE_LINE_MS * 3);
  idle.close();
  await journal.settled();
  assert.equal(lines(root).length, 3);
  // Ten minutes of polls once a second, written as they would be: ten lines.
  for (let s = 0; s < 600; s++) {
    idle.count('todo', at + s * 1000, 3);
    if ((s + 1) % 60 === 0) t.mock.timers.tick(IDLE_LINE_MS);
  }
  idle.close();
  await journal.settled();
  const ten = lines(root).slice(3);
  assert.equal(ten.length, 10);
  assert.ok(ten.every((l) => l['calls'] === 60));
});
