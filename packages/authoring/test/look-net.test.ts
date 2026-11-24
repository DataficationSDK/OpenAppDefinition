/**
 * Through the public `look`, in its own thread: a listener of the test's
 * own on 127.0.0.1 stands behind every address of an app that calls the web
 * as it opens, from a rule, from a source that refreshes, from an image and
 * when a button is pressed, with the sample covering one address and not
 * the other. Nothing arrives. As a control, the same app on a plain host
 * with the reference providers, allowed to reach a private address, does
 * reach the listener: so its silence during the looks is the look's doing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleHost, loadInstance, loadSource, openAppData } from '@openappdefinition/host';
import type { Approver, Decision } from '@openappdefinition/runtime';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** Allows every request. */
const allowAll: Approver = {
  async decide(requests) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

/** Opens the app on a plain host with the reference providers, allowed to reach private addresses, presses Both, and waits until `arrived` says the calls came, at most 10 s. */
async function onPlainHost(definition: string, arrived: () => boolean): Promise<void> {
  const data = mkdtempSync(join(tmpdir(), 'oad-look-net-'));
  try {
    const source = await loadSource({ definition, sample: false, data });
    const store = await openAppData(source.dataDir, source.linked.definition.id);
    const assembled = assembleHost(source, store, { approver: allowAll, askOptional: 'load', providers: { http: { allowPrivate: true, timeoutMs: 5000 } } });
    try {
      const loaded = await loadInstance(assembled, source, store);
      assert.ok(loaded.ok, loaded.ok ? '' : loaded.error.message);
      const app = loaded.app;
      await app.open('visual');
      await app.invoke('both', {}, { surface: 'visual' });
      for (let i = 0; i < 200 && !arrived(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
      await app.close('visual');
      await app.dispose();
    } finally {
      assembled.dispose();
      await store.close();
    }
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
}

function netApp(origin: string): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-net',
    version: '1.0.0',
    meta: { name: 'Net', description: 'Calls out in every way it can.' },
    uses: { catalogs: { core: CORE } },
    capabilities: {
      a: { contract: 'core:http', description: 'A.', config: { origin } },
      b: { contract: 'core:http', description: 'B.', config: { origin } },
    },
    grants: {
      ga: { capability: 'a', scopes: ['http.read'], reason: 'Reads A.' },
      gb: { capability: 'b', scopes: ['http.read'], reason: 'Reads B.' },
    },
    state: {
      line: { type: 'string', initial: 'none', description: 'Last.' },
      feed: { type: { type: 'object' }, sensitive: false, description: 'Feed.', source: { call: 'b.get', with: { path: '/source' }, refresh: { every: 'PT1M', on: ['open'] } } },
    },
    actions: {
      both: {
        description: 'Calls both.',
        steps: [
          { call: 'a.get', with: { path: '/press-a' }, as: 'ra', onError: [{ set: 'state.line', to: '=`a: ${error.message}`' }] },
          { call: 'b.get', with: { path: '/press-b' }, as: 'rb', onError: [{ set: 'state.line', to: '=`b: ${error.message}`' }] },
        ],
      },
      atOpen: { description: 'At open.', steps: [{ call: 'b.get', with: { path: '/open' }, as: 'r', onError: [] }] },
    },
    rules: { onOpen: { description: 'Calls at open.', when: { lifecycle: 'open' }, do: [{ run: 'atOpen' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Home',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=state.line' } },
                { control: 'core:image', props: { source: `${origin}/image.png`, alt: 'img' } },
                { control: 'core:button', props: { label: 'Both' }, on: { press: { run: 'both' } } },
              ],
            },
          },
        },
      },
    },
  };
}

test('a listener behind every address of the app receives nothing from a look', async (t) => {
  const hits: string[] = [];
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    hits.push('connection');
    socket.on('data', (d) => {
      hits.push(d.toString('latin1').slice(0, 40));
      // The caller is answered at once, by a closed connection, so nothing waits on it.
      socket.destroy();
    });
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  const port = (server.address() as { port: number }).port;
  const origin = `https://127.0.0.1:${port}`;
  const path = writeApp(t, netApp(origin), { a: { get: { status: 200, headers: {}, body: 'from sample' } } });
  // The control: on a plain host the app's calls reach the listener, as it opens and when Both is pressed.
  await onPlainHost(path, () => hits.filter((h) => h === 'connection').length >= 3);
  const reached = hits.filter((h) => h === 'connection').length;
  assert.ok(reached >= 3, `the plain host made ${reached} connections: ${JSON.stringify(hits)}`);
  for (const s of sockets) s.destroy();
  hits.length = 0;
  for (const allowOptional of ['when needed', 'at once'] as const) {
    const r = await look({ definition: path }, { now: NOW, allowOptional, acts: [{ press: 'Both' }, { press: 'Both' }] });
    assert.equal(r.ok, true, r.failure);
    assert.match(lookText(r), /b: b\.get failed: the service could not be reached/);
  }
  // Anything sent late would have a moment to arrive.
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(hits, []);
});
