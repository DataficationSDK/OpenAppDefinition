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

function small(agent: Record<string, unknown>): Definition {
  return {
    oad: '0.2',
    id: 'com.example.small',
    version: '1.0.0',
    meta: { name: 'Small', description: 'Small.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { files: { contract: 'core:files', description: 'Files.' }, people: { contract: 'core:directory', description: 'People.' } },
    grants: {
      pick: { capability: 'files', scopes: ['files.pick'], reason: 'Pick.' },
      managers: { capability: 'people', scopes: ['directory.read'], operations: ['manager'], reason: 'Managers.' },
    },
    state: {
      secret: { type: 'number', initial: 1, sensitive: true },
      doubled: { type: 'number', derive: 'state.secret * 2' },
      shown: { type: 'number', derive: 'state.secret > 0 ? 1 : 0', sensitive: false },
      helper: { type: 'number', initial: 0, internal: true },
      plain: { type: 'number', initial: 0 },
    },
    actions: {
      ask: { description: 'Ask.', confirm: { message: 'Sure?' }, steps: [] },
      quiet: { description: 'Quiet.', steps: [] },
    },
    surfaces: { agent, visual: { start: 'home', views: { home: { state: { draft: { type: 'number' } }, body: { control: 'core:text', props: { value: 'x' } } } } } },
  } as unknown as Definition;
}

test('resources follow effective sensitivity, never include internal entries or view state', async () => {
  const byDefault = agentManifest(await linkDefinition(small({})));
  assert.deepEqual(byDefault.resources.map((r) => r.name), ['shown', 'plain']);
  const included = agentManifest(await linkDefinition(small({ resources: { include: ['doubled', 'helper', 'draft', 'plain'] } })));
  assert.deepEqual(included.resources.map((r) => [r.name, r.sensitive]), [['doubled', true], ['plain', undefined]]);
});

test('a tool whose confirmation carries a message needs confirmation', async () => {
  const manifest = agentManifest(await linkDefinition(small({})));
  assert.deepEqual(manifest.tools.map((t) => [t.name, t.confirm]), [['ask', true], ['quiet', false]]);
  assert.ok(!JSON.stringify(manifest).includes('Sure?'), 'the manifest carries no confirmation message');
});

test('requests say whether they are personal and carry their operations', async () => {
  const manifest = agentManifest(await linkDefinition(small({})));
  const pick = manifest.requests.find((r) => r.name === 'pick')!;
  const managers = manifest.requests.find((r) => r.name === 'managers')!;
  assert.equal(pick.personal, true);
  assert.equal(pick.operations, undefined);
  assert.equal(managers.personal, false);
  assert.deepEqual(managers.operations, ['manager']);
});

test('include lists may name a part’s exported action, state entry and event', async () => {
  const manifest = agentManifest(await linkDefinition(readDefinition(join(repo, 'conformance/0.2/semantic/valid/grants-and-parts.oad.json'))));
  assert.deepEqual(manifest.tools.map((t) => t.name), ['deposit', 'budget.logDeposit']);
  assert.ok(manifest.tools[1]!.description.length > 0);
  assert.deepEqual(manifest.resources.map((r) => r.name), ['goal', 'budget.saved']);
  assert.deepEqual(manifest.events, [{ name: 'budget.goalReached', description: 'Raised by the included app budget.' }]);
  const send = manifest.requests.find((r) => r.name === 'sendAlerts')!;
  assert.deepEqual(send.operations, ['send']);
});

test('a part name the part does not export is not offered', async () => {
  const def = readDefinition(join(repo, 'conformance/0.2/semantic/valid/grants-and-parts.oad.json')) as unknown as Record<string, any>;
  def['surfaces']['agent']['tools']['include'].push('budget.private');
  def['surfaces']['agent']['resources']['include'].push('budget.hidden', 'nobody.saved');
  const manifest = agentManifest(await linkDefinition(def as unknown as Definition));
  assert.deepEqual(manifest.tools.map((t) => t.name), ['deposit', 'budget.logDeposit']);
  assert.deepEqual(manifest.resources.map((r) => r.name), ['goal', 'budget.saved']);
});

test('the manifest lists the main sections in order, with computed labels and conditions in words', async () => {
  const manifest = agentManifest(await linkDefinition(readDefinition(join(repo, 'conformance/0.2/semantic/valid/navigation.oad.json'))));
  assert.deepEqual(manifest.navigation, [
    { view: 'items', label: 'the text “Items ([the number of entries in items])”', labelComputed: true, icon: 'list' },
    { view: 'totals', label: 'Totals', offeredWhen: 'the user has the finance role' },
    { view: 'settings', label: "“Réglages” if the user's language setting is “fr”; otherwise “Settings”", labelComputed: true, icon: 'settings' },
  ]);
  const none = agentManifest(await linkDefinition(readDefinition(kitchenSink)));
  assert.equal(none.navigation, undefined);
});

test('the manifest lists the declared entries of a navigation from the app\'s data: a group with its heading, a repeated section with its list in words, never the entries of the list', async () => {
  const manifest = agentManifest(await linkDefinition(readDefinition(join(repo, 'conformance/0.2/semantic/valid/navigation-from-data.oad.json'))));
  assert.deepEqual(manifest.navigation, [
    { view: 'activity', label: 'Activity', icon: 'bell' },
    { group: 'the text “Channels ([the number of entries in channels])”', groupComputed: true, sections: [
      { view: 'channel', label: 'name of c', labelComputed: true, offeredWhen: '(it is not true that muted of c, or false if there is none) and i is less than 100', forEach: 'channels' },
      { view: 'newChannel', label: 'New channel', icon: 'add' },
    ] },
    { view: 'channel', label: 'General' },
    { group: 'Searches', offeredWhen: 'the number of entries in pinned is more than 0', sections: [
      { view: 'search', label: 'the text “[the position (counting from 0) plus 1]. [the current entry]”', labelComputed: true, forEach: 'pinned' },
    ] },
  ]);
  // A count and an input are how a section is drawn and opened: the manifest says no more of them than before.
  const keys = new Set<string>();
  JSON.stringify(manifest.navigation, (k, v) => { keys.add(k); return v; });
  assert.ok(!keys.has('count') && !keys.has('with'));
  assert.ok(!JSON.stringify(manifest.navigation).includes('general'));
});

test('the manifest gives no value written in the definition that can become a sensitive value', async () => {
  const def = {
    oad: '0.2', id: 'com.example.codes', version: '1.0.0', meta: { name: 'Codes', description: 'Codes.' },
    state: { pin: { type: 'string?', sensitive: true }, note: { type: 'string?' } },
    actions: {
      setPin: { description: 'Set the code.', input: { code: { type: 'string', default: 'hidden-marker' }, label: { type: 'string', default: 'shown-default' } }, steps: [{ set: 'state.pin', to: '=input.code' }] },
      pick: { description: 'Pick.', steps: [{ emit: 'picked', with: { code: 'hidden-marker', label: 'shown-const' } }] },
    },
    rules: { keep: { description: 'Keep.', when: { event: 'picked' }, do: [{ set: 'state.pin', to: '=event.code' }] } },
    surfaces: { agent: { events: { include: ['picked'] } } },
  };
  const manifest = agentManifest(await linkDefinition(def as unknown as Definition));
  const text = JSON.stringify(manifest);
  assert.ok(!text.includes('hidden-marker'));
  const props = (manifest.tools[0]!.inputSchema as any).properties;
  assert.equal(props.code.default, undefined);
  assert.equal(props.label.default, 'shown-default');
  const payload = (manifest.events[0]!.payload as any).properties;
  assert.deepEqual(payload.code, { type: 'string' });
  assert.deepEqual(payload.label, { const: 'shown-const' });
});
