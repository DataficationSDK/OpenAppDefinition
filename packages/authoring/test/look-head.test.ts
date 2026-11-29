/**
 * The head of a look says only what it knows: a look that did not open and
 * lists nothing under asked leaves the line out rather than say the app
 * asks for nothing, and the owner who holds every role holds those of the
 * app's parts too, as the host's directory gives them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

function askingApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-head',
    version: '1.0.0',
    meta: { name: 'Asks', description: 'Asks to notify.' },
    uses: { catalogs: { core: CORE } },
    roles: { organizer: { description: 'Sets things up.' } },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you things.' } },
    grants: { tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you when something changes.' } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Asks', body: { control: 'core:text', props: { value: 'hello' } } } } } },
  };
}

test('a look that fails before its host exists does not say the app asks for nothing', async (t) => {
  const path = writeApp(t, askingApp());
  // The people are refused before the host is made.
  const refused = await look({ definition: path }, { now: NOW, people: [{ id: 'olu', name: 'Olu', roles: ['boss'] }] });
  assert.equal(refused.ok, false);
  assert.match(refused.failure!, /^The role boss, given to the owner, Olu, is not one this app declares/);
  assert.doesNotMatch(lookText(refused), /^asked/m);
  assert.match(lookText(refused), /^checks: passed, no warnings\nnot opened: /m);
  // A definition that is not there.
  const missing = await look({ definition: join(dirname(path), 'nothere.oad.json') }, { now: NOW });
  assert.equal(missing.ok, false);
  assert.doesNotMatch(lookText(missing), /^asked/m);
  // A look that opened says what was asked, and says nothing when nothing was.
  const opened = await look({ definition: path }, { now: NOW });
  assert.match(lookText(opened), /^asked:\n {2}tellMe \(required\): allowed$/m);
  const none = await look({ definition: writeApp(t, { ...askingApp(), capabilities: undefined, grants: undefined }) }, { now: NOW });
  assert.equal(none.ok, true, JSON.stringify(none.diagnostics ?? none.failure));
  assert.match(lookText(none), /^asked: nothing$/m);
});

test('the owner who holds every role holds those of the app\'s parts too, as the host\'s directory gives them', async (t) => {
  const root = {
    ...askingApp(),
    uses: { catalogs: { core: CORE }, definitions: { inner: { id: 'com.example.look-head-inner', version: '^1.0.0', source: './inner.oad.json' } } },
    parts: { inner: { definition: 'inner' } },
  };
  const path = writeApp(t, root);
  writeFileSync(
    join(dirname(path), 'inner.oad.json'),
    JSON.stringify({ oad: '0.2', id: 'com.example.look-head-inner', version: '1.0.0', meta: { name: 'Inner', description: 'A part.' }, uses: { catalogs: { core: CORE } }, roles: { checker: { description: 'Checks.' } } }),
  );
  const r = await look({ definition: path }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  assert.deepEqual(r.person, { id: 'local-user', name: 'You', owner: true, roles: ['checker', 'organizer'], everyRole: true });
  assert.match(lookText(r), /^looking as: local-user "You", the owner, who holds every role: checker, organizer$/m);
});
