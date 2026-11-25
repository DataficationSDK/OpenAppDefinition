/**
 * No version is started on the server's own thread before its checks were
 * timed in a thread of their own in this process: not by create_app, and not
 * by the first open_app of a server over a folder that already holds the
 * app. A time belongs to the definition and the sample document it was
 * taken with. The timing threads are few at once, a call that finds them
 * busy is told so, and closing the server ends them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import workerThreads from 'node:worker_threads';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MAX_EXPLAINING, threads } from '../src/drafts.ts';
import { MAX_START_CHECK_MS } from '../src/server-runs.ts';
import { createAuthoringServer } from '../src/server.ts';
import type { AuthoringServerOptions } from '../src/server.ts';
import { AGENT, counter, readDefinition } from './drafts-fixtures.ts';
import { RELEASED_FILE, REPORTS_SAMPLE, STALLS_HELD, STALLS_TIMED } from './drafts-thread-entry.ts';
import { addressIn, connected, named, statusAt } from './server-helpers.ts';

const STAND_IN = new URL('./drafts-thread-entry.ts', import.meta.url);
const TOO_SLOW = "The app \"counter\" was not started, since checking it took 7777 ms in a thread of its own, and the host checks it again on this server's own thread as it starts it, which the server does only when that takes at most 5000 ms; make the definition smaller or simpler with change_app.";
/** Why a version whose checks were never timed is not started, at the default bound. */
const UNTIMED = `The app "counter" was not started, since it could not be checked in time in a thread of its own, and the host checks it again on this server's own thread as it starts it, which the server does only when that takes at most ${MAX_START_CHECK_MS} ms; open_app checks it again and starts it when that is quick enough, or make the definition smaller or simpler with change_app.`;

/** Counts the threads started from the stand-in, and how many are alive at once at most, until `restore`. */
function countThreads(): { started: () => number; alive: () => number; most: () => number; restore(): void } {
  const Original = workerThreads.Worker;
  let started = 0;
  let alive = 0;
  let most = 0;
  class Counted extends Original {
    constructor(entry: string | URL, options?: workerThreads.WorkerOptions) {
      super(entry, options);
      if (String(entry) !== STAND_IN.href) return;
      started++;
      alive++;
      most = Math.max(most, alive);
      this.once('exit', () => alive--);
    }
  }
  (workerThreads as { Worker: unknown }).Worker = Counted;
  syncBuiltinESMExports();
  return {
    started: () => started,
    alive: () => alive,
    most: () => most,
    restore: () => {
      (workerThreads as { Worker: unknown }).Worker = Original;
      syncBuiltinESMExports();
    },
  };
}

/** A second server over the same drafts folder, with a client joined to it. */
async function again(t: { after(fn: () => unknown): void }, folder: string, options: Partial<AuthoringServerOptions>): Promise<(tool: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>> {
  return (await another(t, folder, options)).call;
}

/** A second server over the same drafts folder, with a client joined to it, and a way to close it. */
async function another(t: { after(fn: () => unknown): void }, folder: string, options: Partial<AuthoringServerOptions>): Promise<{ call: (tool: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>; close(): Promise<void> }> {
  const served = await createAuthoringServer({ drafts: folder, host: { timeouts: { approvalMs: 20_000, closeMs: 2000 } }, ...options });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), served.server.connect(b)]);
  const close = async (): Promise<void> => {
    await client.close().catch(() => {});
    await served.close();
  };
  t.after(close);
  return {
    close,
    call: async (tool, args) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true };
    },
  };
}

test('a version measured as too slow is not started by create_app, nor by the first open_app of a new server, nor timed again after', async (t) => {
  const threads = countThreads();
  t.after(() => threads.restore());
  const options = { threadEntry: STAND_IN, maxStartCheckMs: 5000 };
  const c = await connected(t, options);
  // The stand-in says the checks took 7777 ms when a sample document is given.
  const made = await c.call('create_app', { name: 'counter', definition: counter({ meta: { name: 'Counter', description: REPORTS_SAMPLE } }), sample: {}, intent: 'count' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  assert.ok(made.text.includes(`The app could not be started: ${TOO_SLOW}`), made.text.slice(0, 800));
  assert.ok(!made.text.includes('Address for the person'));
  assert.deepEqual(c.served.drafts.checkTime('counter', (await c.served.drafts.readDraft('counter') as { digest: string }).digest), 7777);
  assert.equal((readDefinition(c.folder, 'counter')['meta'] as { description: string }).description, REPORTS_SAMPLE);
  await c.client.close();
  await c.served.close();
  const call = await again(t, c.folder, options);
  const before = threads.started();
  const first = await call('open_app', { name: 'counter' });
  assert.equal(first.isError, true);
  assert.equal(first.text, TOO_SLOW);
  assert.equal(threads.started(), before + 1, 'the first open_app of the new server timed the version in a thread');
  const later = await call('open_app', { name: 'counter' });
  assert.equal(later.text, TOO_SLOW);
  assert.equal(threads.started(), before + 1, 'a version measured as too slow is refused by that time, not timed again');
});

test('a version whose timing never answers is not started by create_app, nor by the first open_app of a new server, and each open_app times it again', async (t) => {
  const threads = countThreads();
  t.after(() => threads.restore());
  const options = { threadEntry: STAND_IN, explainTimeoutMs: 2000 };
  const c = await connected(t, options);
  const made = await c.call('create_app', { name: 'counter', definition: counter({ meta: { name: 'Counter', description: STALLS_TIMED } }), intent: 'count' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  assert.ok(made.text.includes(`The app could not be started: ${UNTIMED}`), made.text.slice(0, 800));
  assert.equal((readDefinition(c.folder, 'counter')['meta'] as { description: string }).description, STALLS_TIMED);
  await c.client.close();
  await c.served.close();
  const call = await again(t, c.folder, options);
  for (let i = 1; i <= 2; i++) {
    const before = threads.started();
    const opened = await call('open_app', { name: 'counter' });
    assert.equal(opened.isError, true);
    assert.equal(opened.text, UNTIMED);
    assert.equal(threads.started(), before + 1, `open_app ${i} timed the version again`);
  }
});

test('a version timed as quick is started by create_app and by the first open_app of a new server', async (t) => {
  // Without a sample document the stand-in says the checks took 1111 ms.
  const options = { threadEntry: STAND_IN, maxStartCheckMs: 5000 };
  const c = await connected(t, options);
  const made = await c.call('create_app', { name: 'counter', definition: counter({ meta: { name: 'Counter', description: REPORTS_SAMPLE } }), intent: 'count' });
  assert.equal(made.isError, false, made.text.slice(0, 400));
  assert.equal(await statusAt(addressIn(made.text)), 200);
  await c.client.close();
  await c.served.close();
  const call = await again(t, c.folder, options);
  const opened = await call('open_app', { name: 'counter' });
  assert.equal(opened.isError, false, opened.text);
  assert.equal(await statusAt(addressIn(opened.text)), 200);
});

test('timing threads are few at once however often open_app is called, and closing the server ends them at once', async (t) => {
  const threads = countThreads();
  t.after(() => threads.restore());
  // The time limit is far past the test's own, so only closing can end these threads.
  const c = await connected(t, { threadEntry: STAND_IN, explainTimeoutMs: 600_000 });
  const names = ['a', 'b', 'c', 'd', 'e'];
  for (const n of names) {
    const made = await c.served.drafts.createDraft({ name: n, definition: named(`com.example.${n}`, { meta: { name: n, description: STALLS_TIMED } }), intent: 'make', by: AGENT });
    assert.ok(made.ok, JSON.stringify(made).slice(0, 300));
  }
  const calls = [...names, 'a', 'a', 'b'].map((n) => c.call('open_app', { name: n }));
  while (threads.alive() < MAX_EXPLAINING) await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
  assert.equal(threads.most(), MAX_EXPLAINING, `at most ${MAX_EXPLAINING} timing threads are alive at once`);
  await c.served.close();
  const answers = await Promise.allSettled(calls);
  // Without closing, these threads would live until their time limit, far past the test's.
  while (threads.alive() > 0) await new Promise((r) => setImmediate(r));
  assert.ok(threads.most() <= MAX_EXPLAINING);
  for (const a of answers) if (a.status === 'fulfilled') assert.ok(!a.value.text.includes('Address for the person'));
});

const BUSY = 'The app "ordinary" was not started, since the tools were busy with other work, so its checks were not timed yet; open_app times them and starts it in a moment.';

for (const how of ['another server', 'the person, by hand'] as const) {
  test(`a time is kept for the sample document it was taken with: a sample given by ${how} is timed before a start`, async (t) => {
    // The stand-in says the checks took 1111 ms without a sample document and 7777 ms with one.
    const options = { threadEntry: STAND_IN, maxStartCheckMs: 5000, maxRunning: 1 };
    const a = await connected(t, options);
    const made = await a.call('create_app', { name: 'x', definition: counter({ meta: { name: 'X', description: REPORTS_SAMPLE } }), intent: 'make x' });
    assert.ok(made.text.includes('Address for the person'), made.text.slice(0, 600));
    // A second app stops x to make room, so that the next open_app starts it.
    const y = await a.call('create_app', { name: 'y', definition: counter({ id: 'com.example.y' }), intent: 'make y' });
    assert.ok(y.text.includes('"x" was stopped to make room'), y.text.slice(0, 800));
    if (how === 'another server') {
      const b = await another(t, a.folder, options);
      const changed = await b.call('change_app', { name: 'x', patch: [], sample: {}, intent: 'add a sample' });
      assert.equal(changed.isError, false, changed.text);
      await b.close();
    } else writeFileSync(join(a.folder, 'x', 'sample-data.json'), '{}');
    const opened = await a.call('open_app', { name: 'x' });
    assert.equal(opened.isError, true, opened.text);
    assert.equal(opened.text, TOO_SLOW.replace('"counter"', '"x"'));
  });
}

test('a version measured as too slow with its sample document is timed again once another server removed the sample, and started', async (t) => {
  const options = { threadEntry: STAND_IN, maxStartCheckMs: 5000 };
  const a = await connected(t, options);
  const made = await a.call('create_app', { name: 'x', definition: counter({ meta: { name: 'X', description: REPORTS_SAMPLE } }), sample: {}, intent: 'make x' });
  assert.ok(made.text.includes(TOO_SLOW.replace('"counter"', '"x"')), made.text.slice(0, 800));
  const b = await another(t, a.folder, options);
  assert.equal((await b.call('change_app', { name: 'x', patch: [], sample: null, intent: 'drop the sample' })).isError, false);
  await b.close();
  const opened = await a.call('open_app', { name: 'x' });
  assert.equal(opened.isError, false, opened.text);
  assert.equal(await statusAt(addressIn(opened.text)), 200);
});

for (const stalled of [2, 7]) {
  test(`an ordinary app is told the tools are busy, not that it is too large, while ${stalled} other calls hold every thread, and the next open_app starts it`, async (t) => {
    const c = await connected(t, { threadEntry: STAND_IN, explainTimeoutMs: 600_000 });
    const names = Array.from({ length: stalled }, (_, i) => `held-${i}`);
    for (const n of names) assert.ok((await c.served.drafts.createDraft({ name: n, definition: named(n, { meta: { name: n, description: STALLS_HELD } }), intent: 'make', by: AGENT })).ok);
    const held = names.map((n) => c.call('open_app', { name: n }));
    // Every thread holds a timing of these apps, and the rest of them wait, before the ordinary app asks.
    while (threads.working < Math.min(stalled, MAX_EXPLAINING) || threads.waiting < Math.max(0, stalled - MAX_EXPLAINING)) await new Promise((r) => setTimeout(r, 5));
    const made = await c.call('create_app', { name: 'ordinary', definition: counter({ id: 'com.example.ordinary' }), intent: 'make an ordinary app' });
    assert.equal(made.isError, false, made.text.slice(0, 400));
    assert.ok(made.text.includes(`The app could not be started: ${BUSY}`), made.text.slice(0, 800));
    assert.ok(!/smaller|simpler/.test(made.text), made.text.slice(0, 800));
    // A change got no thread either: it is not made, and the model is told to call it again.
    const changed = await c.call('change_app', { name: 'ordinary', patch: [{ op: 'replace', path: '/meta/name', value: 'Ordinary' }], intent: 'rename' });
    assert.equal(changed.isError, true);
    assert.equal(changed.text, 'The change was not made, and nothing was written: the tools were busy with other work, so what the change does could not be worked out now. Call change_app again with the same patch in a moment.');
    assert.equal((readDefinition(c.folder, 'ordinary')['meta'] as { name: string }).name, 'Counter');
    for (const n of names) writeFileSync(join(c.folder, n, RELEASED_FILE), '');
    await Promise.all(held);
    const opened = await c.call('open_app', { name: 'ordinary' });
    assert.equal(opened.isError, false, opened.text);
    assert.equal(await statusAt(addressIn(opened.text)), 200);
  });
}
