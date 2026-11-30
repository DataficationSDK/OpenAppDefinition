/**
 * Which connections promise that what is done under a scope stays inside
 * the app (`ProviderInstance.contained`), and what a runtime then asks for
 * when it runs the examples on these providers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import { Host, ManualClock, SeededRandom } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver, Decision } from '@openappdefinition/runtime';
import { NOTICES_NOT_ASKED, SAMPLE_NOT_ASKED, controlProviders, keptInside, notifyProvider, providersFor, scriptedProviders } from '../src/index.ts';
import { readSampleBeside } from '../src/node.ts';
import { EXAMPLES, alice, appA, connect, exampleRegistry, readJson, repo } from './helpers.ts';

test('notifications are kept inside only when the host says it shows them inside the app, and then only to the person', async () => {
  assert.equal((await connect(notifyProvider())).contained, undefined);
  const inside = await connect(notifyProvider({ shownInside: true }));
  assert.deepEqual(inside.contained, { 'notify.self': NOTICES_NOT_ASKED });
});

/** A definition with one capability on each contract named, and a request on every scope of it. */
function linkedWith(capabilities: Record<string, { contract: string; config?: unknown }>) {
  const registry = exampleRegistry();
  const linked = check(
    {
      oad: '0.2',
      id: 'com.example.kept',
      version: '1.0.0',
      meta: { name: 'Kept', description: 'Kept inside.' },
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
      capabilities: Object.fromEntries(Object.entries(capabilities).map(([a, c]) => [a, { description: 'C.', ...c }])),
    },
    registry,
  ).linked;
  assert.ok(linked !== undefined);
  return linked;
}

async function connected(set: ReturnType<typeof providersFor>, contract: string, alias: string, config: unknown = {}) {
  const p = set.providers.find((x) => x.contract === contract);
  assert.ok(p !== undefined, contract);
  return p.connect(config, { app: appA, alias, part: [] });
}

test('records and people the sample gives are kept inside the app; the reference records, directory and web are not', async () => {
  const linked = linkedWith({
    tickets: { contract: 'core:records', config: { collection: 'tickets' } },
    notes: { contract: 'core:records', config: { collection: 'notes' } },
    people: { contract: 'core:directory' },
    web: { contract: 'core:http', config: { origin: 'https://example.com' } },
  });
  const sample = { tickets: { $records: [{ id: 't1', title: 'One' }] }, people: { $people: [{ id: 'p1', name: 'Pat' }] } };
  const set = providersFor(linked, { sample });
  const tickets = await connected(set, 'org.openappdefinition.core:records', 'tickets', { collection: 'tickets' });
  assert.equal(tickets.contained?.['records.read'], SAMPLE_NOT_ASKED);
  assert.equal(tickets.contained?.['records.write'], SAMPLE_NOT_ASKED);
  assert.equal((await connected(set, 'org.openappdefinition.core:records', 'notes', { collection: 'notes' })).contained, undefined, 'records the host keeps of its own promise nothing');
  assert.equal((await connected(set, 'org.openappdefinition.core:directory', 'people')).contained?.['directory.read'], SAMPLE_NOT_ASKED);
  assert.equal((await connected(set, 'org.openappdefinition.core:http', 'web', { origin: 'https://example.com' })).contained, undefined);
  // A collection the host shares among instances is not inside one app.
  const shared = providersFor(linked, { sample, recordOptions: { hostCollection: () => true } });
  assert.equal((await connected(shared, 'org.openappdefinition.core:records', 'tickets', { collection: 'tickets' })).contained, undefined);
});

test('a scripted connection is kept inside only while the sample alone answers it', async () => {
  const linked = linkedWith({ web: { contract: 'core:http', config: { origin: 'https://example.com' } }, other: { contract: 'core:http', config: { origin: 'https://example.org' } } });
  const plain = scriptedProviders(linked, { web: { get: { status: 200 } }, other: { get: { status: 200 } } });
  const web = await plain.providerFor('org.openappdefinition.core:http', '0.2.0')!.connect({}, { app: appA, alias: 'web', part: [] });
  assert.equal(web.contained?.['http.read'], SAMPLE_NOT_ASKED, 'an answer from the sample reaches no network');
  const handled = scriptedProviders(linked, { web: { get: { status: 200 } }, other: { get: { status: 200 } } }, { handlers: { 'web.get': () => ({ status: 200 }) } });
  const p = handled.providerFor('org.openappdefinition.core:http', '0.2.0')!;
  assert.equal((await p.connect({}, { app: appA, alias: 'web', part: [] })).contained, undefined, 'a handler is the host\'s own code');
  assert.equal((await p.connect({}, { app: appA, alias: 'other', part: [] })).contained?.['http.read'], SAMPLE_NOT_ASKED);
});

test('controlProviders passes the promise on, and keptInside makes it for a host\'s own connection', async () => {
  const linked = linkedWith({ tickets: { contract: 'core:records', config: { collection: 'tickets' } } });
  const set = providersFor(linked, { sample: { tickets: { $records: [] } } });
  const control = controlProviders(linked, set.providers);
  const c = await control.providers[0]!.connect({ collection: 'tickets' }, { app: appA, alias: 'tickets', part: [] });
  assert.equal(c.contained?.['records.read'], SAMPLE_NOT_ASKED);
  let called = 0;
  const own = keptInside({ call: async () => ++called }, ['a.read'], 'kept here');
  assert.deepEqual(own.contained, { 'a.read': 'kept here' });
  assert.equal(await own.call('x', {}, {} as never), 1);
});

/** What nobody is asked for, and what the approver is asked, when the example runs on these providers with its own sample. */
async function run(name: string): Promise<{ asked: string[]; contained: string[]; byUse: string[] }> {
  const registry = exampleRegistry();
  const path = join(repo, `examples/${name}/${name}.oad.json`);
  const definition = readJson(path);
  const linked = check(definition, registry).linked;
  assert.ok(linked !== undefined);
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  const set = providersFor(linked, { clock, sample: readSampleBeside(path), notify: { shownInside: true } });
  const asked: ApprovalRequest[] = [];
  const approver: Approver = {
    async decide(requests) {
      asked.push(...requests);
      const out: Record<string, Decision> = {};
      for (const r of requests) out[r.key] = {};
      return out;
    },
  };
  const host = new Host({ registry, providers: set.providers, approver, clock, random: new SeededRandom(1), isHostReference: set.isHostReference, codeRunner: { run: async () => [] } });
  const r = await host.load(definition, { principal: alice });
  assert.ok(r.ok, !r.ok ? r.error.message : '');
  const views = r.app.grants();
  await r.app.dispose();
  return { asked: asked.map((q) => q.key).sort(), contained: views.filter((v) => v.contained).map((v) => v.key).sort(), byUse: views.filter((v) => v.byUse).map((v) => v.key).sort() };
}

test('the examples on their own samples: only what reaches something real is asked', async () => {
  const expected: Record<string, { asked: string[]; contained: string[]; byUse: string[] }> = {
    'component-gallery': { asked: [], contained: [], byUse: [] },
    // Optional requests wait to be asked, so only required ones show among `asked` here.
    'expense-agent': { asked: [], contained: ['fileClaims', 'followClaims', 'readPolicy', 'reminders'], byUse: [] },
    'five-in-a-row': { asked: [], contained: ['computerPlayer'], byUse: [] },
    'grid-sketch': { asked: [], contained: [], byUse: ['saveFiles'] },
    'orrery': { asked: [], contained: [], byUse: [] },
    'purchase-approval': { asked: ['escalateUnattended', 'notifyApprovers'], contained: ['lookUpPeople'], byUse: [] },
    'rosette': { asked: [], contained: [], byUse: [] },
    'site-inspection': { asked: [], contained: ['fileReports', 'siteLocation'], byUse: ['problemPhotos'] },
    'slide': { asked: [], contained: [], byUse: [] },
    'stackfall': { asked: [], contained: [], byUse: [] },
    'support-dashboard': { asked: [], contained: ['readTickets'], byUse: [] },
    'support-dashboard-premium': { asked: [], contained: ['readTickets'], byUse: ['chartExport'] },
    // The trip planner declines its part's notices.
    'trip-planner': { asked: [], contained: ['savings.readSavingsDeposits', 'tripNotices'], byUse: [] },
    'trip-savings': { asked: [], contained: ['progressNotices', 'readSavingsDeposits'], byUse: [] },
    'word-game': { asked: [], contained: ['wordList'], byUse: [] },
  };
  assert.deepEqual(Object.keys(expected).sort(), [...EXAMPLES].sort());
  for (const name of EXAMPLES) assert.deepEqual(await run(name), expected[name], name);
});

test('with keptInside false no connection promises anything, as on a host whose services are real', async () => {
  const linked = linkedWith({ tickets: { contract: 'core:records', config: { collection: 'tickets' } }, notify: { contract: 'core:notify' } });
  const set = providersFor(linked, { sample: { tickets: { $records: [] } }, notify: { shownInside: true }, keptInside: false });
  assert.equal((await connected(set, 'org.openappdefinition.core:records', 'tickets', { collection: 'tickets' })).contained, undefined);
  assert.equal((await connected(set, 'org.openappdefinition.core:notify', 'notify')).contained, undefined);
  const records = await connected(set, 'org.openappdefinition.core:records', 'tickets', { collection: 'tickets' });
  assert.deepEqual(await records.call('list', {}, { principal: alice, person: { id: 'alice', name: 'Alice' }, signal: new AbortController().signal } as never), { items: [], next: null, total: 0 });
});
