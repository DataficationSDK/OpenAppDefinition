/**
 * What the model is told when the app runs in another process on the same
 * drafts folder: a client that is shown apps hears nothing of where it runs
 * and gets the changed app like any other, and a client that draws nothing
 * is told that the address works while the other copy of the tools runs it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { CHANGED_SENTENCE, ELSEWHERE_SENTENCE, SCREEN_SENTENCE } from '../src/server-text.ts';
import { isScreenData } from '../src/screen/frame-run.ts';
import { counter, tempRoot } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, addressIn } from './server-helpers.ts';
import { serverProcess } from './server-owner-helpers.ts';
import { handleOf, raw, standInPage, textOf } from './server-page-fixtures.ts';
import { createAuthoringServer } from '../src/server.ts';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const STAND_IN = standInPage();
const standInBuilder: ScreenBuilder = async () => STAND_IN;

/** A server of the tools in this process on `drafts`, with a client that declares `capabilities`. */
async function here(t: { after(fn: () => void | Promise<void>): void }, drafts: string, capabilities: Record<string, unknown>): Promise<Client> {
  const served = await createAuthoringServer({ drafts, screenBuilder: standInBuilder, host: { timeouts: { closeMs: 2000 } } });
  const client = new Client({ name: 'words-test', version: '1' }, { capabilities });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), served.server.connect(b)]);
  t.after(async () => {
    await client.close().catch(() => {});
    await served.close();
  });
  return client;
}

test('the sentences for a client that is shown apps say the person sees the app in the chat and that the one shown above folds to one line, and none says whether what they enter is kept or that they use it there', () => {
  assert.equal(SCREEN_SENTENCE, 'The person sees this app in the chat, under this call. Do not describe the screen; say in one sentence what the app does. Do not mention an address, a server or a browser on your own. When the person asks for the app in their browser, call open_app.');
  assert.equal(CHANGED_SENTENCE, 'The person sees the app as it is now in the chat, under this call, and the app shown above it in the conversation folds to one line. Do not describe the screen.');
  for (const s of [SCREEN_SENTENCE, CHANGED_SENTENCE]) assert.doesNotMatch(s, /follows|\buses\b/);
  for (const s of [SCREEN_SENTENCE, CHANGED_SENTENCE]) assert.doesNotMatch(s, /preview|kept|sample/);
});

test('an app another process runs: a client that draws nothing is told that the address works while the other copy runs it, and list_apps says so; a client that is shown apps hears nothing of it, and a change carries the app', async (t) => {
  const { drafts } = tempRoot(t);
  const other = await serverProcess(t, drafts);
  const created = await other.call('create_app', { name: 'counter', definition: counter(), intent: 'Count' });
  assert.equal(created.isError, false, created.text);
  const url = addressIn(created.text);

  const plain = await here(t, drafts, {});
  const opened = textOf(await raw(plain, 'open_app', { name: 'counter' }));
  assert.equal(opened, `"counter" runs at ${url}\nGive the person this address to open in their browser. ${ELSEWHERE_SENTENCE}`);
  assert.doesNotMatch(opened, /this server runs|server starts again/);
  assert.equal(textOf(await raw(plain, 'list_apps', {})), 'counter: "Counter", version 1.0.0, running in another copy of these tools');

  const drawing = await here(t, drafts, DRAWS_SCREENS);
  assert.equal(textOf(await raw(drawing, 'list_apps', {})), 'counter: "Counter", version 1.0.0');
  const changed = await raw(drawing, 'change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally' });
  assert.equal(changed.isError, undefined, textOf(changed));
  assert.ok(isScreenData(changed.structuredContent), JSON.stringify(changed.structuredContent));
  assert.equal(typeof handleOf(changed), 'string');
  assert.ok(textOf(changed).endsWith(`\n\n${CHANGED_SENTENCE}`), textOf(changed));
  assert.doesNotMatch(textOf(changed), /another copy|server|process|thread|port|The open page/);
  // For a client that draws nothing, the change says what the other copy did with it, once it looked within a bounded wait, and claims nothing when it had not.
  const plainChanged = textOf(await raw(plain, 'change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Count' }], intent: 'Call it Count' }));
  assert.match(plainChanged, /\n(?:The open page: the app now runs version 1\.0\.2, and a page that is open loads it by itself, at the same address\.|The open page: the app runs in another copy of these tools on the same folder, which starts a new version by itself once it has looked at it; it had not yet looked at this one when this answer was given, so open_app tells whether it runs\.)$/);
});
