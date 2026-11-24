import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { runApp } from '../src/index.ts';
import { HeadlessPage, addressOf, byId, counterDefinition, countText, openAllowing, tempDir, writeApp } from './helpers.ts';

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

test('a headless page tells a listener whenever it receives something, until the listener is removed', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data') });
  t.after(() => running.close());
  const page = await openAllowing(running.url);
  t.after(() => page.close());
  let heard = 0;
  const seen: string[] = [];
  const remove = page.onChange(() => {
    heard++;
    seen.push(countText(page.tree()));
  });
  await page.session!.event(byId(page.tree(), 'bump').key, 'press', {});
  await page.treeWhere((tree) => countText(tree) === 'Count 1');
  assert.ok(heard > 0, 'told of what arrived');
  assert.ok(seen.includes('Count 1'), 'told once the new tree was there');
  remove();
  const before = heard;
  await page.session!.event(byId(page.tree(), 'bump').key, 'press', {});
  await page.treeWhere((tree) => countText(tree) === 'Count 2');
  assert.equal(heard, before, 'not told once removed');
  // Removing twice is harmless, and other listeners are kept.
  remove();
  let other = 0;
  const removeOther = page.onChange(() => other++);
  await page.session!.event(byId(page.tree(), 'bump').key, 'press', {});
  await page.treeWhere((tree) => countText(tree) === 'Count 3');
  assert.ok(other > 0);
  removeOther();
});
