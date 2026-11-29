/**
 * Every provider has a name a person can read when asked for a permission:
 * the host's own when it gives one, otherwise a default that says what
 * serves the capability, and that says so when it is sample data.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import { Host, ManualClock, SeededRandom } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver, CapabilityProvider, Decision } from '@openappdefinition/runtime';
import {
  DEFAULT_PROVIDER_NAMES,
  DEMO_PROVIDER_NAME,
  MAX_PROVIDER_NAME,
  clipboardProvider,
  controlProviders,
  directoryProvider,
  filesProvider,
  httpProvider,
  locationProvider,
  mediaProvider,
  notifyProvider,
  providersFor,
  recordsProvider,
  schedulerProvider,
  scriptedProviders,
  shareProvider,
} from '../src/index.ts';
import { readSampleBeside } from '../src/node.ts';
import { alice, exampleRegistry, readJson, repo } from './helpers.ts';

const factories: Record<string, (options: { name?: string }) => CapabilityProvider> = {
  notify: (o) => notifyProvider(o),
  scheduler: (o) => schedulerProvider(o),
  http: (o) => httpProvider(o),
  files: (o) => filesProvider(o),
  media: (o) => mediaProvider(o),
  location: (o) => locationProvider(o),
  directory: (o) => directoryProvider(o),
  records: (o) => recordsProvider(o),
  share: (o) => shareProvider(o),
  clipboard: (o) => clipboardProvider(o),
};

const example = 'trip-savings';
const examplePath = join(repo, `examples/${example}/${example}.oad.json`);
function linkedExample() {
  const registry = exampleRegistry();
  const definition = readJson(examplePath);
  const linked = check(definition, registry).linked;
  assert.ok(linked !== undefined);
  return { registry, definition, linked };
}

/** A definition with one record store per alias. */
function stores(aliases: string[]) {
  const linked = check(
    {
      oad: '0.2',
      id: 'com.example.stores',
      version: '1.0.0',
      meta: { name: 'Stores', description: 'Record stores.' },
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
      capabilities: Object.fromEntries(aliases.map((a) => [a, { contract: 'core:records', description: 'Store.', config: { collection: a } }])),
    },
    exampleRegistry(),
  ).linked;
  assert.ok(linked !== undefined);
  return linked;
}

const storeNames = (providers: CapabilityProvider[]): (string | undefined)[] => providers.filter((p) => p.contract === 'org.openappdefinition.core:records').map((p) => p.name);
const oneSample = { a: { list: { records: [], total: 0 } } };

function assertReadable(p: CapabilityProvider, what: string): void {
  assert.equal(typeof p.name, 'string', `${what} has a name`);
  const name = p.name!;
  assert.ok(name.trim() === name && name.length > 0, `${what}: ${name}`);
  assert.ok([...name].length <= MAX_PROVIDER_NAME, `${what}: ${name} is longer than ${MAX_PROVIDER_NAME}`);
  assert.ok(!name.includes(p.id) && !name.includes('openappdefinition') && !name.includes(p.contract), `${what}: ${name} is an identifier`);
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(name), `${what} is plain text`);
}

test('names: every factory has a default name a person can read, within the limit and free of its identifier', () => {
  for (const [key, make] of Object.entries(factories)) {
    const p = make({});
    assertReadable(p, key);
    assert.equal(p.name, DEFAULT_PROVIDER_NAMES[key as keyof typeof DEFAULT_PROVIDER_NAMES]);
  }
  const { linked } = linkedExample();
  const scripted = scriptedProviders(linked, readSampleBeside(examplePath));
  assert.ok(scripted.providers.length > 0);
  for (const p of scripted.providers) {
    assertReadable(p, p.id);
    assert.equal(p.name, 'Sample data, not a real service');
  }
  for (const p of providersFor(linked, { sample: readSampleBeside(examplePath) }).providers) assertReadable(p, p.id);
});

test('names: a name passed in is used, trimmed, and one that is not plain text of 1 to 80 characters is refused', () => {
  for (const [key, make] of Object.entries(factories)) {
    assert.equal(make({ name: '  The office server  ' }).name, 'The office server', key);
    for (const bad of ['', '   ', 'x'.repeat(MAX_PROVIDER_NAME + 1), 'two\nlines', 42 as unknown as string]) {
      assert.throws(() => make({ name: bad }), TypeError, `${key} with ${JSON.stringify(bad)}`);
    }
    assert.equal(make({ name: 'é'.repeat(MAX_PROVIDER_NAME) }).name, 'é'.repeat(MAX_PROVIDER_NAME));
  }
  const { linked } = linkedExample();
  assert.ok(scriptedProviders(linked, {}, { name: 'Practice bank' }).providers.every((p) => p.name === 'Practice bank'));
  // Through providersFor: the reference provider's options, the scripted providers' options, and both mixed.
  assert.deepEqual(storeNames(providersFor(stores(['a']), { recordOptions: { name: 'Office records' } }).providers), ['Office records']);
  assert.deepEqual(storeNames(providersFor(stores(['a']), { sample: oneSample, scripted: { name: 'Practice data' } }).providers), ['Practice data']);
  assert.deepEqual(storeNames(providersFor(stores(['a', 'b']), { sample: oneSample, recordOptions: { name: 'Office records' } }).providers), ['Sample data or Office records']);
  // Steering the providers keeps their names.
  const steered = stores(['a']);
  assert.deepEqual(storeNames(controlProviders(steered, providersFor(steered, { recordOptions: { name: 'Office records' } }).providers).providers), ['Office records']);
});

test('names: a provider that mixes sample data with a reference provider says it is sample data, and what else answers', () => {
  const named = (aliases: string[], sample: unknown) => storeNames(providersFor(stores(aliases), { sample }).providers);
  // Sample answers for one store and none for the other: the other is kept by the host.
  assert.deepEqual(named(['a', 'b'], oneSample), ['Sample data or records kept by this host']);
  // Sample answers for every store: sample data alone.
  assert.deepEqual(named(['a'], oneSample), ['Sample data, not a real service']);
  // No sample answers: the reference provider alone.
  assert.deepEqual(named(['a'], {}), [DEFAULT_PROVIDER_NAMES.records]);
});

/** What the approver was asked, and every request as the person's view shows it, asked or not. */
async function askedFor(sample: unknown): Promise<{ asked: ApprovalRequest[]; shown: ApprovalRequest[]; contained: string[] }> {
  const { registry, definition, linked } = linkedExample();
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  const set = providersFor(linked, { clock, sample });
  const asked: ApprovalRequest[] = [];
  const approver: Approver = {
    async decide(requests: ApprovalRequest[]) {
      asked.push(...requests);
      const out: Record<string, Decision> = {};
      for (const r of requests) out[[...r.part, r.name].join('.')] = {};
      return out;
    },
  };
  const host = new Host({ registry, providers: set.providers, approver, clock, random: new SeededRandom(1), isHostReference: set.isHostReference });
  const r = await host.load(definition, { principal: alice });
  assert.ok(r.ok);
  const views = r.app.grants();
  const shown = views.flatMap((v) => (v.request === undefined ? [] : [v.request]));
  const contained = views.filter((v) => v.contained).map((v) => v.key);
  await r.app.dispose();
  return { asked, shown, contained };
}

test('names: a permission request built by a real runtime for a sample provider carries its name', async () => {
  const { asked, shown, contained } = await askedFor({ bank: { listTransactions: [] } });
  const sample = shown.filter((q) => q.provider?.id.includes('.scripted.') === true);
  assert.ok(sample.length > 0, JSON.stringify(shown.map((q) => q.provider)));
  for (const q of sample) assert.equal(q.provider?.name, 'Sample data, not a real service');
  // Sample data is nobody's: what is answered from it is kept inside the app, and nobody is asked for it.
  for (const q of sample) assert.ok(contained.includes(q.key) && !asked.some((a) => a.key === q.key), q.key);
  const reference = shown.filter((q) => q.provider?.id === 'org.openappdefinition.providers.notify');
  for (const q of reference) assert.equal(q.provider?.name, DEFAULT_PROVIDER_NAMES.notify);
});

test('names: the example\'s own sample is answered by the demonstration bank, and the request says it is not a real one', async () => {
  const { asked, shown, contained } = await askedFor(readSampleBeside(examplePath));
  const bank = shown.filter((q) => q.name === 'readSavingsDeposits');
  assert.deepEqual(bank.map((q) => [q.provider?.id, q.provider?.name]), [['org.openappdefinition.providers.demo.finance', DEMO_PROVIDER_NAME]]);
  assert.ok(contained.includes('readSavingsDeposits'), 'a demonstration bank keeps everything inside the app');
  assert.equal(asked.some((q) => q.name === 'readSavingsDeposits'), false);
});
