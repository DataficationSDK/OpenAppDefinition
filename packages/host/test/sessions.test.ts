import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { runApp } from '../src/index.ts';
import { HeadlessPage, addressOf, counterDefinition, openAllowing, tempDir, writeApp } from './helpers.ts';

test('a person on every device they may have, with every agent session beside them, is never refused by the sessions per person', async (t) => {
  const dir = tempDir(t);
  const devices = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8'];
  // Five agent sessions and eight devices: more than the runtime's default of eight, and more than eight and the host's default four agent sessions.
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), people: [{ id: 'owner', name: 'Owner' }, { id: 'mem', name: 'Mem', devices }], agent: { for: 'mem' }, limits: { agentSessions: 5 }, timeouts: { pageGraceMs: 0 } });
  t.after(() => running.close());
  // Shared among people, the owner answers the sheet first.
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  for (let i = 0; i < 5; i++) {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
    t.after(() => client.close());
    assert.ok((await client.listTools()).tools.length > 0);
  }
  for (const d of devices) {
    const page = await HeadlessPage.open(addressOf(running, 'mem', d));
    t.after(() => page.close());
    await page.ready();
  }
});
