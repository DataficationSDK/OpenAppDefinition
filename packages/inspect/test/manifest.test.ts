import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Definition } from '@openappdefinition/core';
import { agentManifest, withHeldGrants } from '../src/index.ts';
import { linkDefinition, readDefinition, repo } from './load.ts';

const kitchenSink = join(repo, 'conformance/0.2/semantic/valid/kitchen-sink.oad.json');

test('an app with no agent surface still has a manifest that exposes nothing to agents', async () => {
  const minimal = agentManifest(await linkDefinition(readDefinition(join(repo, 'conformance/0.2/semantic/valid/minimal.oad.json'))));
  assert.deepEqual(minimal, {
    oadAgentManifest: '0.2',
    id: 'com.example.semantic-minimal',
    version: '1.0.0',
    meta: { name: 'Minimal', description: 'Only the four required keys, which is semantically clean.' },
    tools: [],
    resources: [],
    events: [],
    requests: [],
    grants: null,
  });
  const def = readDefinition(join(repo, 'conformance/0.2/semantic/valid/kitchen-sink.oad.json')) as unknown as Record<string, any>;
  delete def['surfaces']['agent'];
  const noAgent = agentManifest(await linkDefinition(def as unknown as Definition));
  assert.deepEqual([noAgent.tools, noAgent.resources, noAgent.events], [[], [], []]);
  assert.equal(noAgent.instructions, undefined);
  assert.equal(noAgent.requests.length, 6, 'requests are still listed');
  assert.equal(noAgent.grants, null);
});

test('tools follow include, exclude, internal and describe', async () => {
  const manifest = agentManifest(await linkDefinition(readDefinition(kitchenSink)));
  assert.deepEqual(manifest.tools.map((t) => t.name), ['submit', 'approve', 'saveItem', 'startTour', 'deposit', 'remind']);
  const submit = manifest.tools[0]!;
  assert.equal(submit.description, 'Submit a purchase request in whole currency units.');
  assert.deepEqual(submit.inputSchema['required'], ['amount']);
  assert.deepEqual(submit.outputSchema, { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'string' });
  assert.equal(submit.confirm, false);
  assert.equal(submit.conditions, 'the amount given is more than 0');
  assert.equal(manifest.tools[1]!.confirm, true);
  assert.equal(manifest.tools[1]!.conditions, 'the user has the manager role');
  assert.equal(manifest.instructions, 'Submit requests for the user and approve them only when asked.');
  assert.equal(manifest.grants, null);
});

test('resources follow include and keep sensitive entries out unless listed', async () => {
  const def = readDefinition(kitchenSink) as unknown as Record<string, any>;
  def['state']['goal']['sensitive'] = true;
  def['state']['draft']['sensitive'] = true;
  const manifest = agentManifest(await linkDefinition(def as unknown as Definition));
  assert.deepEqual(manifest.resources.map((r) => r.name), ['requests', 'goal']);
  assert.equal(manifest.resources[1]!.sensitive, true);
  assert.equal(manifest.resources[0]!.kind, 'stored');
  delete def['surfaces']['agent']['resources'];
  const open = agentManifest(await linkDefinition(def as unknown as Definition));
  assert.ok(!open.resources.some((r) => r.name === 'goal' || r.name === 'draft'), 'sensitive entries are exposed only when listed');
  assert.ok(open.resources.some((r) => r.name === 'items' && r.kind === 'sourced' && r.source === 'store.list'));
  assert.ok(open.resources.some((r) => r.name === 'itemCount' && r.kind === 'derived'));
});

test('the manifest carries no initial values', async () => {
  const def = readDefinition(kitchenSink) as unknown as Record<string, any>;
  def['state']['goal']['initial'] = 987654321;
  def['state']['payment']['initial'] = { kind: 'card', last4: '1357' };
  delete def['surfaces']['agent']['resources'];
  const text = JSON.stringify(agentManifest(await linkDefinition(def as unknown as Definition)));
  assert.ok(!text.includes('987654321'));
  assert.ok(!text.includes('1357'));
});

test('requests include parts’ requests as narrowed, and omit declined ones', async () => {
  const manifest = agentManifest(await linkDefinition(readDefinition(kitchenSink)));
  assert.deepEqual(manifest.requests.map((r) => [r.name, r.part?.join('.') ?? '']), [['items', ''], ['tell', ''], ['wake', ''], ['images', ''], ['scoring', ''], ['sendAlerts', 'budget']]);
  const part = manifest.requests[5]!;
  assert.deepEqual(part.rate, { count: 5, per: 'P1D' });
  assert.equal(part.duration, 'P7D');
  assert.equal(part.where, 'size(input.text) < 200');
  assert.equal(part.reason, 'Tell you when you reach the goal.');
  assert.deepEqual(part.scopes, [{ name: 'alerts.send', description: 'Send you alerts.', sensitivity: 'low' }]);
});

test('events list payloads where they can be known', async () => {
  const manifest = agentManifest(await linkDefinition(readDefinition(kitchenSink)));
  const small = manifest.events.find((e) => e.name === 'smallRequest')!;
  assert.deepEqual(Object.keys((small.payload!['properties'] as object)), ['points']);
  const flow = manifest.events.find((e) => e.name === 'flow:onboarding')!;
  assert.deepEqual(flow.payload!['required'], ['from', 'to', 'event', 'key']);
});

test('a host adds the grants it holds without changing the rest', async () => {
  const manifest = agentManifest(await linkDefinition(readDefinition(kitchenSink)));
  const held = withHeldGrants(manifest, [{ request: 'items', scopes: ['store.read'], expires: '2027-01-01T00:00:00Z' }]);
  assert.deepEqual(held.grants, [{ request: 'items', scopes: ['store.read'], expires: '2027-01-01T00:00:00Z' }]);
  assert.equal(manifest.grants, null);
  assert.deepEqual({ ...held, grants: null }, manifest);
});
