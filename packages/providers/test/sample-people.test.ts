// A sample document can give the people of a directory capability under
// `$people`: what validateSample accepts and reports, and how providersFor
// answers such a capability (with the reference directory provider over
// those people, so each person has their own manager and the top person
// none).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import type { CapabilityProvider, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { DEFAULT_PROVIDER_NAMES, SAMPLE_PEOPLE, peopleProblems, providersFor, scriptedProviders, validateSample } from '../src/index.ts';
import { alice, appA, appB, ctx, readJson, refuses, repo } from './helpers.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** A part with a directory of its own, which its parent does not map. */
const part = {
  oad: '0.2',
  id: 'com.example.roster',
  version: '1.0.0',
  meta: { name: 'Roster', description: 'Names people.' },
  uses: { catalogs: { core: CORE } },
  capabilities: { staff: { contract: 'core:directory', description: 'The people.' } },
};

const approvals = {
  oad: '0.2',
  id: 'com.example.approvals',
  version: '1.0.0',
  meta: { name: 'Approvals', description: 'Asks managers.' },
  uses: { catalogs: { core: CORE }, definitions: { roster: { id: 'com.example.roster', version: '^1.0.0' } } },
  capabilities: {
    people: { contract: 'core:directory', description: 'Who manages whom.' },
    others: { contract: 'core:directory', description: 'Another directory, the host’s own.' },
    alerts: { contract: 'core:notify', description: 'Tell people things.' },
  },
  parts: { kid: { definition: 'roster' } },
};

function linkedOf(definition: unknown, extra: unknown[] = [part]): Linked {
  const reg = new MemoryRegistry();
  reg.tryAdd(readJson(join(repo, 'catalogs/core/core.oadcatalog.json')));
  for (const d of extra) reg.tryAdd(d);
  const r = check(definition, reg);
  assert.ok(r.linked !== undefined, JSON.stringify(r.diagnostics.filter((d) => d.severity === 'error')));
  return r.linked;
}

/** A small organization: Mara at the top, Ben and Ana under her, Ivo under Ben. */
const TEAM = [
  { id: 'mara', name: 'Mara Lind', roles: ['manager'] },
  { id: 'ben', name: 'Ben Okafor', roles: ['manager', 'finance'], manager: 'mara' },
  { id: 'ana', name: 'Ana Silva', manager: 'mara' },
  { id: 'ivo', name: 'Ivo Marić', roles: ['finance'], manager: 'ben' },
];

const person = (id: string, name: string): Principal => ({ id, kind: 'person', name, roles: [], onBehalfOf: null });

function directoryOf(providers: CapabilityProvider[]): CapabilityProvider {
  const p = providers.find((x) => x.contract === 'org.openappdefinition.core:directory');
  assert.ok(p !== undefined, 'a directory provider');
  return p;
}

async function open(providers: CapabilityProvider[], alias = 'people', part: string[] = [], app = appA): Promise<ProviderInstance> {
  return directoryOf(providers).connect({}, { app, alias, part });
}

const idOf = (v: unknown): string | null => (v === null ? null : (v as { id: string }).id);

// The format

test('validateSample: people under $people for a directory capability, and under the dotted key of a part, have no problems', () => {
  const linked = linkedOf(approvals);
  assert.deepEqual(validateSample(linked, { people: { [SAMPLE_PEOPLE]: TEAM }, 'kid.staff': { $people: [{ id: 'x', name: 'X' }] } }), []);
  assert.equal(SAMPLE_PEOPLE, '$people');
});

test('validateSample: each way $people can be wrong is reported with its path and what to do', () => {
  const linked = linkedOf(approvals);
  const problems = (sample: unknown): string[] => validateSample(linked, sample).map((p) => `${p.path}: ${p.message}`);
  assert.deepEqual(problems({ alerts: { $people: [] } }), [
    'alerts.$people: only a capability of org.openappdefinition.core:directory lists people under $people; alerts is a capability of org.openappdefinition.core:notify, so give the outputs of its operations instead',
  ]);
  assert.deepEqual(problems({ people: { $people: TEAM, manager: null } }), ['people.manager: people gives its people under $people, and those people answer every operation, manager too; remove this output']);
  assert.deepEqual(problems({ $person: { ana: { people: { $people: TEAM } } } }), [
    "$person.ana.people.$people: a directory is the organization's: every person of the app reads the same people, so give them under people.$people at the top level of the document",
  ]);
  assert.deepEqual(problems({ people: { $people: TEAM }, $person: { ana: { people: { me: null } } } }), [
    '$person.ana.people.me: people gives its people under $people for everyone, so the people answer every operation and answers for one person are never used; remove them',
  ]);
  assert.match(problems({ people: { $people: { mara: {} } } })[0]!, /^people\.\$people: the people must be a list/);
  assert.deepEqual(
    problems({
      people: {
        $people: [
          'mara',
          { id: 'mara', name: 'Mara', email: 'm@example.com' },
          { id: 'mara', name: 'Mara again' },
          { id: '', name: 'Nobody' },
          { id: 'ben', name: '' },
          { id: 'ana', name: 'Ana', roles: 'finance' },
          { id: 'ivo', name: 'Ivo', manager: 'zed' },
          { id: 'eve', name: 'Eve', manager: 'eve' },
        ],
      },
    }).map((p) => p.split(': ')[0]),
    ['people.$people.0', 'people.$people.1.email', 'people.$people.2.id', 'people.$people.3.id', 'people.$people.4.name', 'people.$people.5.roles', 'people.$people.6.manager', 'people.$people.7.manager'],
  );
  assert.deepEqual(problems({ people: { $people: Array.from({ length: 1001 }, (_, i) => ({ id: `p${i}`, name: 'P' })) } }), ['people.$people: a directory lists at most 1000 people, and this list has 1001; give fewer']);
  assert.deepEqual(problems({ people: { $peoples: [] } }), ['people.$peoples: the contract org.openappdefinition.core:directory has no operation $peoples; the people of a directory go under $people']);
});

test('peopleProblems: a manager named before or after the person both count, and a list with none is fine', () => {
  assert.deepEqual(peopleProblems([{ id: 'a', name: 'A', manager: 'b' }, { id: 'b', name: 'B' }]), []);
  assert.deepEqual(peopleProblems([]), []);
});

// Answering

test('providersFor: a directory given $people answers each person’s own manager, and none for the top person', async () => {
  const set = providersFor(linkedOf(approvals), { sample: { people: { $people: TEAM } } });
  const dir = await open(set.providers);
  assert.equal(idOf(await dir.call('manager', { of: 'ana' }, ctx())), 'mara');
  assert.equal(idOf(await dir.call('manager', { of: 'ivo' }, ctx())), 'ben');
  assert.equal(await dir.call('manager', { of: 'mara' }, ctx()), null, 'nobody manages the top person');
  assert.equal(await dir.call('manager', { of: 'nobody' }, ctx()), null);
  assert.equal(idOf(await dir.call('manager', {}, ctx(person('ivo', 'Ivo')))), 'ben', 'without of, the manager of the person the call is made for');
  await refuses(dir.call('me', {}, ctx(alice)), /you are not in the directory/);
  assert.deepEqual(((await dir.call('members', { role: 'finance' }, ctx())) as { id: string }[]).map((p) => p.id), ['ben', 'ivo']);
  assert.deepEqual(((await dir.call('find', { text: 'maric' }, ctx())) as { id: string }[]).map((p) => p.id), ['ivo']);
  assert.deepEqual(await dir.call('get', { id: 'mara' }, ctx()), { id: 'mara', kind: 'person', name: 'Mara Lind', roles: ['manager'], onBehalfOf: null });
  // The scripted providers record no call for it: the reference directory answered.
  assert.deepEqual(set.scripted.calls({ alias: 'people' }), []);
});

test('providersFor: the people answer only their alias; another directory capability is the host’s own, and a part answers from its dotted key', async () => {
  const set = providersFor(linkedOf(approvals), { sample: { people: { $people: TEAM }, 'kid.staff': { $people: [{ id: 'x', name: 'Xan', manager: 'y' }, { id: 'y', name: 'Yun' }] } }, directory: { people: [{ id: 'ana', name: 'Ana from the host' }] } });
  const others = await open(set.providers, 'others');
  assert.equal(((await others.call('get', { id: 'ana' }, ctx())) as { name: string }).name, 'Ana from the host');
  assert.equal(await others.call('get', { id: 'mara' }, ctx()), null);
  const kid = await open(set.providers, 'staff', ['kid']);
  assert.equal(idOf(await kid.call('manager', { of: 'x' }, ctx())), 'y');
  assert.equal(await kid.call('get', { id: 'mara' }, ctx()), null);
  assert.equal(directoryOf(set.providers).name, "Sample data or people listed in this host's directory", 'one directory from the sample and one the host keeps');
});

test('providersFor: every instance reads the same people, and a directory named wholly by the sample is named as sample data', async () => {
  const { parts: _parts, ...alone } = approvals;
  const linked = linkedOf({ ...alone, uses: { catalogs: { core: CORE } }, capabilities: { people: approvals.capabilities.people } }, []);
  const set = providersFor(linked, { sample: { people: { $people: TEAM } } });
  assert.equal(directoryOf(set.providers).name, DEFAULT_PROVIDER_NAMES.sample);
  const a = await open(set.providers, 'people', [], appA);
  const b = await open(set.providers, 'people', [], appB);
  assert.equal(idOf(await a.call('manager', { of: 'ivo' }, ctx())), 'ben');
  assert.equal(idOf(await b.call('manager', { of: 'ivo' }, ctx())), 'ben');
});

test('providersFor: people a directory cannot hold fail the connection and say why', async () => {
  const set = providersFor(linkedOf(approvals), { sample: { people: { $people: [{ id: 'a', name: 'A', manager: 'zed' }] } } });
  await assert.rejects(Promise.resolve().then(() => open(set.providers)), /the people the sample gives for people cannot make a directory: person 0\.manager: the manager must be the id of a person in this list/);
});

test('scripted providers on their own do not answer from $people, and say why', async () => {
  const scripted = scriptedProviders(linkedOf(approvals), { people: { $people: TEAM } });
  assert.equal(scripted.covers('people'), true);
  assert.deepEqual(scripted.people('people'), TEAM);
  assert.equal(scripted.people('others'), undefined);
  const conn = await scripted.providerFor('org.openappdefinition.core:directory')!.connect({}, { app: appA, alias: 'people' });
  await refuses(conn.call('manager', { of: 'ana' }, ctx()), /^people gives the people of its directory, which only a directory provider answers from$/);
});
