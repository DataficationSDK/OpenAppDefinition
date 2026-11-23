/**
 * The reference providers behind a real host: the runtime's gate checks the
 * grant, and the provider holds the line where a grant condition alone
 * could be fooled.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryRegistry, check } from '@openappdefinition/core';
import { Host, ManualClock, SeededRandom } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver, CapabilityProvider, Decision, ProviderInstance } from '@openappdefinition/runtime';
import { providersFor, recordsProvider } from '../src/index.ts';
import type { FetchLike } from '../src/index.ts';
import { alice, counter, readJson, repo, ticks } from './helpers.ts';

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

const definition = {
  oad: '0.2',
  id: 'com.example.tickets',
  version: '1.0.0',
  meta: { name: 'Tickets', description: 'Reads tickets from a service and keeps notes.' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
  capabilities: {
    api: { contract: 'core:http', description: 'The ticket service.', config: { origin: 'https://api.example.com', auth: 'host' } },
    notes: { contract: 'core:records', description: 'Shared notes.', config: { collection: 'notes' } },
  },
  grants: {
    readTickets: { capability: 'api', scopes: ['http.read'], reason: 'Fetch tickets.', where: "input.path.startsWith('/v1/tickets')" },
    useNotes: { capability: 'notes', scopes: ['records.read', 'records.write'], reason: 'Keep notes.' },
  },
  state: {
    status: { type: 'integer?', description: 'Status of the last fetch.' },
    problem: { type: 'string?', description: 'Why the last fetch failed.' },
    heard: { type: 'integer', initial: 0, description: 'Note changes heard.' },
  },
  actions: {
    fetch: {
      description: 'Fetch a path.',
      input: { path: { type: 'string', description: 'Path.' } },
      steps: [{ call: 'api.get', with: { path: '=input.path' }, as: 'r', onError: [{ set: 'state.problem', to: '=error.message' }] }, { set: 'state.status', to: '=r == null ? null : r.status' }],
    },
    note: { description: 'Add a note.', input: { text: { type: 'string', description: 'Text.' } }, steps: [{ call: 'notes.create', with: { fields: { text: '=input.text' } } }] },
  },
  rules: { onNote: { description: 'Count note changes.', when: { event: 'notes.changed' }, do: [{ set: 'state.heard', to: '=state.heard + 1' }] } },
  surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Notes' } } } } } },
};

test('host: a dot segment that passes a grant condition is still refused, and the secret stays out of the audit log', async () => {
  const reg = new MemoryRegistry();
  reg.tryAdd(readJson(join(repo, 'catalogs/core/core.oadcatalog.json')));
  const r = check(definition, reg);
  assert.ok(r.linked !== undefined, JSON.stringify(r.diagnostics.filter((d) => d.severity === 'error')));
  const sent: string[] = [];
  const fetch: FetchLike = async (url) => {
    sent.push(url);
    return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
  };
  const clock = new ManualClock();
  const set = providersFor(r.linked, { clock, newId: counter(), http: { fetch, secrets: { 'https://api.example.com': 'Bearer host-secret-abcdef' } } });
  const host = new Host({ registry: reg, providers: set.providers, approver: approveAll, clock, random: new SeededRandom(1) });
  const loaded = await host.load(definition, { principal: alice });
  assert.ok(loaded.ok, loaded.ok ? '' : `${loaded.error.message} ${JSON.stringify(loaded.diagnostics)}`);
  const app = loaded.app;
  // An event of a capability that names no person reaches each active session: Alice's, while she has the app open.
  await app.open('visual');
  const ctx = { principal: alice, surface: null } as const;
  assert.ok((await app.invoke('fetch', { path: '/v1/tickets/42' }, ctx)).ok);
  assert.equal(app.snapshot().state['status'], 200);
  // The grant condition is true for this path, and the URL parser would turn it into /admin.
  await app.invoke('fetch', { path: '/v1/tickets/../../admin' }, ctx);
  assert.match(String(app.snapshot().state['problem']), /\.\. segments/);
  await app.invoke('fetch', { path: '/v1/tickets/%2e%2e/%2e%2e/admin' }, ctx);
  assert.match(String(app.snapshot().state['problem']), /encoded character/);
  // The grant condition itself refuses other paths before the provider is asked.
  await app.invoke('fetch', { path: '/admin' }, ctx);
  assert.deepEqual(sent, ['https://api.example.com/v1/tickets/42']);
  // Capability events from the records store reach the app's rules.
  assert.ok((await app.invoke('note', { text: 'hello' }, ctx)).ok);
  await ticks(3);
  await app.settled();
  assert.equal(app.snapshot().state['heard'], 1);
  assert.equal(set.records.snapshot().collections.find((c) => c.name === 'notes')?.records.length, 1);
  assert.ok(!JSON.stringify(host.audit.snapshot()).includes('host-secret'));
  await app.dispose();
});

/** A provider whose events are held until the test releases them, so that they arrive when no call is in flight. */
function holding(p: CapabilityProvider): { provider: CapabilityProvider; release(): number } {
  const held: (() => void)[] = [];
  const provider: CapabilityProvider = {
    ...p,
    connect(config, cctx) {
      const i = p.connect(config, cctx) as ProviderInstance;
      return {
        call: (operation, input, c) => i.call(operation, input, c),
        subscribe: (event, listener) => i.subscribe!(event, (payload, about) => held.push(() => listener(payload, about))),
        dispose: () => i.dispose?.(),
      };
    },
  };
  return {
    provider,
    release() {
      const now = held.splice(0);
      for (const f of now) f();
      return now.length;
    },
  };
}

test('host: a rule that writes to the collection it listens to stops at the cascade limit when each change arrives after its write returned', async () => {
  const reg = new MemoryRegistry();
  reg.tryAdd(readJson(join(repo, 'catalogs/core/core.oadcatalog.json')));
  const clock = new ManualClock();
  const records = recordsProvider({ newId: counter(), clock });
  const held = holding(records);
  const host = new Host({ registry: reg, providers: [held.provider], approver: approveAll, clock, random: new SeededRandom(1) });
  const loaded = await host.load(
    {
      oad: '0.2',
      id: 'com.example.echo',
      version: '1.0.0',
      meta: { name: 'Echo', description: 'Answers every note with another.' },
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
      capabilities: { notes: { contract: 'core:records', description: 'Notes.', config: { collection: 'notes' } } },
      grants: { useNotes: { capability: 'notes', scopes: ['records.read', 'records.write'], reason: 'Keep notes.' } },
      actions: { note: { description: 'Add a note.', steps: [{ call: 'notes.create', with: { fields: { text: 'first' } } }] } },
      rules: { echo: { description: 'Answer a note.', when: { event: 'notes.changed' }, do: [{ call: 'notes.create', with: { fields: { text: 'echo' } } }] } },
    },
    { principal: alice },
  );
  assert.ok(loaded.ok, loaded.ok ? '' : `${loaded.error.message} ${JSON.stringify(loaded.diagnostics)}`);
  const app = loaded.app;
  await app.open('visual');
  assert.ok((await app.invoke('note', {}, { surface: null })).ok);
  await app.settled();
  // Each change is let through only once the app has settled, so no call is in flight: its level can only come from its about.
  let rounds = 0;
  while (held.release() > 0 && rounds < 40) {
    rounds++;
    await ticks(3);
    await app.settled();
  }
  assert.equal(records.store.snapshot().collections.find((c) => c.name === 'notes')?.records.length, 17, 'the action\'s write and 16 rule levels');
  assert.equal(host.audit.query({}).filter((r) => r.error?.code === 'rule.cascade').length, 1);
  await app.dispose();
});
