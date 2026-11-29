/**
 * The order in which a page's messages are handed to its app: turns, one
 * queue per page, and the page's tools, which take a message's turn as its
 * call comes, so that messages whose calls take longer on their way (the
 * key check, the start of the app, the link) still reach the app in the
 * order the page sent them. A call that carries no message waits for
 * nothing, and the pages of other handles wait for nothing of each other.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTurns } from '../src/app-road.ts';
import type { AppRoad, Turn, ViewAnswer, ViewInput } from '../src/app-road.ts';
import { openDrafts } from '../src/drafts.ts';
import { PageHandles } from '../src/page-handle.ts';
import { createPageTools } from '../src/server-page-tools.ts';
import { AGENT, tempRoot } from './drafts-fixtures.ts';
import { todo } from './server-page-fixtures.ts';

const settle = () => new Promise<void>((r) => setTimeout(r, 0));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test('a turn is ready once every earlier turn of its page is done, in the order they were taken; another page waits for none of them', async () => {
  const turns = createTurns();
  const order: string[] = [];
  const a1 = turns('a');
  const a2 = turns('a');
  const b1 = turns('b');
  const a3 = turns('a');
  for (const [name, t] of [['a1', a1], ['a2', a2], ['b1', b1], ['a3', a3]] as const) void t.ready.then(() => order.push(name));
  await settle();
  assert.deepEqual(order, ['a1', 'b1'], 'the first turn of each page is ready at once');
  a1.done();
  a1.done();
  await settle();
  assert.deepEqual(order, ['a1', 'b1', 'a2'], 'done twice counts once');
  // A turn done before it was ready (its call ended early) lets the next one go once the turns before it are done.
  a3.done();
  await settle();
  assert.deepEqual(order, ['a1', 'b1', 'a2']);
  a2.done();
  await settle();
  assert.deepEqual(order, ['a1', 'b1', 'a2', 'a3']);
  // With every turn of a page done, a new one is ready at once.
  b1.done();
  let ready = false;
  void turns('a').ready.then(() => (ready = true));
  await settle();
  assert.equal(ready, true);
});

const RUNNING: ViewAnswer = { ok: true, state: 'running', epoch: 'e'.repeat(32), version: '1.0.0', current: true };

test('the page\'s tools hand a page\'s messages to the road in the order their calls came, however long each takes on its way', async (t) => {
  const { drafts: folder } = tempRoot(t);
  const drafts = await openDrafts({ folder });
  assert.ok((await drafts.createDraft({ name: 'todo', definition: todo(), intent: 'Make it', by: AGENT })).ok);
  const handles = new PageHandles(drafts);
  const handle = (await handles.mint('todo'))!;
  const other = (await handles.mint('todo'))!;
  const key = (await handles.pageKey())!;
  const handed: string[] = [];
  // The earlier a message, the longer its way to the app takes, as a start of the app or a slow link makes it.
  const delays: Record<string, number> = { m1: 60, m2: 40, m3: 20, m4: 0, o1: 0 };
  const road = {
    view: async (_name: string, input: ViewInput, turn?: Turn) => {
      const m = input.message === undefined ? 'poll' : (JSON.parse(input.message) as { tag: string }).tag;
      await sleep(delays[m] ?? 0);
      await turn?.ready;
      handed.push(m);
      turn?.done();
      return RUNNING;
    },
  } as unknown as AppRoad;
  const tools = createPageTools({ road, handles });
  const message = (tag: string) => JSON.stringify({ v: 2, type: 'back', id: 1, tag });
  const calls = [
    tools.call('app_view', { key, handle, since: -1, message: message('m1') }),
    tools.call('app_view', { key, handle, since: -1, message: message('m2') }),
    tools.call('app_view', { key, handle, since: -1 }),
    tools.call('app_view', { key, handle: other, since: -1, message: message('o1') }),
    tools.call('app_view', { key, handle, since: -1, message: message('m3') }),
    tools.call('app_view', { key, handle, since: -1, message: message('m4') }),
  ];
  await Promise.all(calls);
  assert.deepEqual(handed.filter((m) => m.startsWith('m')), ['m1', 'm2', 'm3', 'm4'], 'in the order the calls came');
  assert.ok(handed.indexOf('poll') < handed.indexOf('m1'), 'a poll waits for no message');
  assert.ok(handed.indexOf('o1') < handed.indexOf('m1'), 'another page waits for none of this page\'s messages');
  // A call refused before it reached the road gives up its turn: the next message of the page is not held back.
  handed.length = 0;
  const refused = tools.call('app_view', { key: 'not the key', handle, since: -1, message: message('m1') });
  const next = tools.call('app_view', { key, handle, since: -1, message: message('m4') });
  await Promise.all([refused, next]);
  assert.deepEqual(handed, ['m4']);
});
