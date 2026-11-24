/**
 * The people directory of the reference host lists the people it was
 * started with: each with their id, their name and their roles as the host
 * admits them, the owner holding every declared role unless their roles are
 * named or were set when the app was first set up. A directory the caller
 * gives, or a sample document that answers for it, still takes its place.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ApprovalRequest, App, Decision, Principal } from '@openappdefinition/runtime';
import { assembleHost, loadInstance, loadSource, openAppData } from '../src/index.ts';
import type { AssembleOptions, PersonSpec } from '../src/index.ts';
import { CORE, tempDir, writeApp } from './helpers.ts';

const allowAll = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

/** An app that writes what the directory says into `line`. */
function directoryApp(): Record<string, unknown> {
  const line = (call: string, input: Record<string, unknown>, to: string): Record<string, unknown> => ({
    description: `Asks the directory: ${call}.`,
    ...(Object.keys(input).length === 0 ? {} : { input }),
    steps: [
      { set: 'state.line', to: '' },
      { call, with: Object.fromEntries(Object.keys(input).map((k) => [k, `=input.${k}`])), as: 'r', onError: [{ set: 'state.line', to: '=`error: ${error.message}`' }] },
      { set: 'state.line', to: `=state.line == "" ? ${to} : state.line` },
    ],
  });
  return {
    oad: '0.2',
    id: 'com.example.hostdirectory',
    version: '1.0.0',
    meta: { name: 'Directory', description: 'Says who is who.' },
    uses: { catalogs: { core: CORE } },
    roles: { organizer: { description: 'Sets things up.' }, helper: { description: 'Helps.' } },
    capabilities: { people: { contract: 'core:directory', description: 'Who is who.' } },
    grants: { who: { capability: 'people', scopes: ['directory.self', 'directory.read'], reason: 'Says who is who.' } },
    state: { line: { type: 'string', initial: '', description: 'What the directory said last.' } },
    actions: {
      me: line('people.me', {}, '`${r.id}|${r.name}|${join(r.roles, ",")}`'),
      members: line('people.members', { role: { type: 'string' } }, 'join(r.map(x, x.id), ",")'),
      get: line('people.get', { id: { type: 'string' } }, 'r == null ? "null" : `${r.id}|${r.name}|${join(r.roles, ",")}`'),
      find: line('people.find', { text: { type: 'string' } }, 'join(r.map(x, x.id), ",")'),
    },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Directory', body: { control: 'core:text', props: { value: '=state.line' } } } } } },
  };
}

/** The app started on a host with `people`, with a session for each of them. */
async function started(
  t: Parameters<typeof tempDir>[0],
  people: PersonSpec[] | undefined,
  options: { sample?: unknown; providers?: AssembleOptions['providers']; dir?: string } = {},
): Promise<{ ask: (who: string, action: string, input?: Record<string, unknown>) => Promise<unknown>; close: () => Promise<void> }> {
  const dir = options.dir ?? tempDir(t);
  const definition = writeApp(dir, directoryApp(), 'app', options.sample);
  const source = await loadSource({ definition, data: join(dir, 'data'), ...(people === undefined ? {} : { people }), ...(options.sample === undefined ? { sample: false } : {}) });
  const store = await openAppData(source.dataDir, source.linked.definition.id);
  const assembled = assembleHost(source, store, { approver: allowAll, askOptional: 'load', people: () => source.people.map((p) => p.id), ...(options.providers === undefined ? {} : { providers: options.providers }) });
  const apps = new Map<string, App>();
  const owner = await loadInstance(assembled, source, store);
  assert.ok(owner.ok, owner.ok ? '' : owner.error.message);
  apps.set(source.people[0]!.id, owner.app);
  for (const p of source.people.slice(1)) {
    assembled.host.admit(owner.app.ref, p.principal, { roles: p.roles ?? [] });
    const member = await loadInstance(assembled, source, store, { principal: p.principal as Principal });
    assert.ok(member.ok, member.ok ? '' : member.error.message);
    apps.set(p.id, member.app);
  }
  for (const app of apps.values()) await app.open('visual');
  return {
    async ask(who, action, input = {}) {
      const app = apps.get(who)!;
      const r = await app.invoke(action, input, { surface: 'visual' });
      assert.ok(r.ok, JSON.stringify(r));
      await app.settled();
      return app.snapshot().state['line'];
    },
    async close() {
      for (const app of apps.values()) await app.dispose();
      assembled.dispose();
      await store.close();
    },
  };
}

const THREE: PersonSpec[] = [
  { id: 'olu', name: 'Olu' },
  { id: 'ana', name: 'Ana', roles: ['organizer'] },
  { id: 'bob', name: 'Bob' },
];

test('on a host with three people, the directory lists each with their name and roles', async (t) => {
  const app = await started(t, THREE);
  try {
    // The owner holds every role the app declares, as the host admits them; a member holds the roles given, or none.
    assert.equal(await app.ask('olu', 'me'), 'olu|Olu|helper,organizer');
    assert.equal(await app.ask('ana', 'me'), 'ana|Ana|organizer');
    assert.equal(await app.ask('bob', 'me'), 'bob|Bob|');
    assert.equal(await app.ask('bob', 'members', { role: 'organizer' }), 'olu,ana');
    assert.equal(await app.ask('ana', 'members', { role: 'helper' }), 'olu');
    assert.equal(await app.ask('olu', 'get', { id: 'ana' }), 'ana|Ana|organizer');
    assert.equal(await app.ask('olu', 'get', { id: 'nobody' }), 'null');
    assert.equal(await app.ask('ana', 'find', { text: 'o' }), 'olu,bob');
  } finally {
    await app.close();
  }
});

test('with no people given, the directory lists the one owner, who holds every role', async (t) => {
  const app = await started(t, undefined);
  try {
    assert.equal(await app.ask('local-user', 'me'), 'local-user|You|helper,organizer');
    assert.equal(await app.ask('local-user', 'members', { role: 'organizer' }), 'local-user');
  } finally {
    await app.close();
  }
});

test("the owner's roles in the directory are those named, or those set when the app was first set up", async (t) => {
  const dir = tempDir(t);
  const first = await started(t, [{ id: 'olu', name: 'Olu', roles: ['organizer'] }, { id: 'ana', name: 'Ana' }], { dir });
  try {
    assert.equal(await first.ask('olu', 'me'), 'olu|Olu|organizer');
  } finally {
    await first.close();
  }
  // Started again without naming them, the owner keeps the roles of the first set up, and the directory says so.
  const again = await started(t, [{ id: 'olu', name: 'Olu' }, { id: 'ana', name: 'Ana' }], { dir });
  try {
    assert.equal(await again.ask('olu', 'me'), 'olu|Olu|organizer');
    assert.equal(await again.ask('ana', 'members', { role: 'helper' }), '');
  } finally {
    await again.close();
  }
});

test("a directory the caller gives wins, and so does a sample document that answers for it", async (t) => {
  const own = await started(t, THREE, { providers: { directory: { people: [{ id: 'olu', name: 'Someone else', roles: [] }] } } });
  try {
    assert.equal(await own.ask('olu', 'me'), 'olu|Someone else|');
    assert.equal(await own.ask('olu', 'members', { role: 'organizer' }), '');
    assert.equal(await own.ask('ana', 'me'), 'error: people.me failed: you are not in the directory');
  } finally {
    await own.close();
  }
  const sampled = await started(t, THREE, { sample: { people: { me: { id: 'sampled', kind: 'person', name: 'Sampled', roles: ['helper'], onBehalfOf: null } } } });
  try {
    assert.equal(await sampled.ask('ana', 'me'), 'sampled|Sampled|helper');
  } finally {
    await sampled.close();
  }
});
