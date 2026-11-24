/**
 * The people directory of a look says what the reference host's says for
 * the same people: the same app, opened on a plain host and in a look with
 * the same people, shows the same screen.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleHost, loadInstance, loadSource, openAppData } from '@openappdefinition/host';
import type { PersonSpec } from '@openappdefinition/host';
import type { ApprovalRequest, Decision } from '@openappdefinition/runtime';
import { createSession, renderText } from '@openappdefinition/view';
import { look } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** An app that shows, as it opens, who the current person is, which roles they hold, who organizes, who helps, and who is called Bob. */
function directoryApp(): Record<string, unknown> {
  const ask = (call: string, input: Record<string, unknown>, as: string): Record<string, unknown> => ({ call, with: input, as, onError: [{ set: 'state.line', to: '=`error: ${error.message}`' }] });
  return {
    oad: '0.2',
    id: 'com.example.look-directory',
    version: '1.0.0',
    meta: { name: 'Directory', description: 'Says who is who.' },
    uses: { catalogs: { core: CORE } },
    roles: { organizer: { description: 'Sets things up.' }, helper: { description: 'Helps.' } },
    capabilities: { people: { contract: 'core:directory', description: 'Who is who.' } },
    grants: { who: { capability: 'people', scopes: ['directory.self', 'directory.read'], reason: 'Says who is who.' } },
    state: { line: { type: 'string', initial: 'nobody yet', description: 'What the directory said.' } },
    actions: {
      read: {
        description: 'Reads the directory.',
        steps: [
          ask('people.me', {}, 'me'),
          ask('people.members', { role: 'organizer' }, 'organizers'),
          ask('people.members', { role: 'helper' }, 'helpers'),
          ask('people.get', { id: 'nobody' }, 'nobody'),
          ask('people.find', { text: 'bob' }, 'bobs'),
          {
            set: 'state.line',
            to: '=`${me.name} (${me.id}) holds ${join(me.roles, " and ")}; organizers: ${join(organizers.map(x, x.name), ", ")}; helpers: ${join(helpers.map(x, x.name), ", ")}; nobody is ${nobody == null ? "not listed" : nobody.name}; bob: ${join(bobs.map(x, x.id), ", ")}`',
          },
        ],
      },
    },
    rules: { onOpen: { description: 'Reads the directory as the app opens.', when: { lifecycle: 'open' }, do: [{ run: 'read' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Directory', body: { control: 'core:text', props: { value: '=state.line' } } } } } },
  };
}

const allowAll = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

/** The screen of `as` when the app is opened on a plain host with `people`, as the view presenter's text gives it. */
async function onHost(definition: string, people: PersonSpec[] | undefined, as: string): Promise<string> {
  const data = mkdtempSync(join(tmpdir(), 'oad-look-directory-'));
  try {
    const source = await loadSource({ definition, sample: false, data, ...(people === undefined ? {} : { people }) });
    const store = await openAppData(source.dataDir, source.linked.definition.id);
    const assembled = assembleHost(source, store, { approver: allowAll, askOptional: 'load', people: () => source.people.map((p) => p.id) });
    try {
      const owner = await loadInstance(assembled, source, store);
      assert.ok(owner.ok, owner.ok ? '' : owner.error.message);
      let app = owner.app;
      for (const p of source.people.slice(1)) assembled.host.admit(owner.app.ref, p.principal, { roles: p.roles ?? [] });
      const person = source.people.find((p) => p.id === as)!;
      if (!person.owner) {
        const member = await loadInstance(assembled, source, store, { principal: person.principal });
        assert.ok(member.ok, member.ok ? '' : member.error.message);
        app = member.app;
      }
      await app.open('visual');
      await app.settled();
      const presenter = createSession(app, { registry: source.registry });
      const text = renderText(presenter.current()).replace(/\n+$/, '');
      await presenter.dispose();
      await owner.app.dispose();
      if (app !== owner.app) await app.dispose();
      return text;
    } finally {
      assembled.dispose();
      await store.close();
    }
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
}

const THREE: PersonSpec[] = [
  { id: 'olu', name: 'Olu' },
  { id: 'ana', name: 'Ana', roles: ['organizer'] },
  { id: 'bob', name: 'Bob' },
];

test('the same people give the same screen on the host and in a look, for each of them and for the default person', async (t) => {
  const definition = writeApp(t, directoryApp());
  const cases: [PersonSpec[] | undefined, string][] = [[THREE, 'olu'], [THREE, 'ana'], [THREE, 'bob'], [undefined, 'local-user']];
  for (const [people, as] of cases) {
    const host = await onHost(definition, people, as);
    const r = await look({ definition, sample: false }, { now: NOW, acts: [], ...(people === undefined ? {} : { people, as }) });
    assert.equal(r.ok, true, r.failure);
    assert.equal(r.screens[0]!.text, host, `as ${as}`);
  }
  // What the screens say, so that the comparison is of something.
  assert.match(await onHost(definition, THREE, 'olu'), /Olu \(olu\) holds helper and organizer; organizers: Olu, Ana; helpers: Olu; nobody is not listed; bob: bob/);
  assert.match(await onHost(definition, THREE, 'bob'), /Bob \(bob\) holds ; organizers: Olu, Ana; helpers: Olu; nobody is not listed; bob: bob/);
  assert.match(await onHost(definition, undefined, 'local-user'), /You \(local-user\) holds helper and organizer; organizers: You; helpers: You;/);
});
