/**
 * An app that carries its pictures inside its file: nothing the agent server
 * gives out holds the bytes of a picture.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeAssetEntry } from '@openappdefinition/core';
import { agentFor, agentSession, alice, connect, loadOk, makeHost, savings } from './helpers.ts';
import { png } from '../../core/test/pictures.ts';

test('no resource, tool list or message of the agent server carries picture bytes', async () => {
  const made = makeAssetEntry(png(5, 4, [12, 34, 56]), { withData: true });
  assert.ok(made.ok);
  const data = made.entry.data!;
  const definition = { ...savings(), assets: { logo: made.entry } };
  const { host } = makeHost();
  const app = await loadOk(host, definition);
  const session = await agentSession(host, app, agentFor(alice));
  for (const a of [app, session]) {
    assert.equal(Object.hasOwn(a.linked.definition.assets!['logo']!, 'data'), false);
    assert.equal(a.linked.definition.assets!['logo']!.digest, made.entry.digest);
  }
  const s = await connect({ host, app: session });
  const { resources } = await s.client.listResources();
  assert.ok(resources.length > 0);
  for (const r of resources) await s.client.readResource({ uri: r.uri });
  await s.client.listTools();
  const everything = s.sent.join('\n');
  assert.ok(everything.includes('/explanation'));
  // A run of the base64 text long enough that it appears only where the picture does.
  assert.equal(everything.includes(data.slice(0, 40)), false);
  assert.equal(everything.includes(data), false);
  await s.close();
});
