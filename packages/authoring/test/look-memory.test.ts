/**
 * The app's own records and the people directory are served from memory: a
 * look says the device is online, so the app's record store works as it
 * does for a person, new for each look, and the directory answers from the
 * people of the look. Every other operation that would reach a network
 * still fails as unreachable.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, exampleDefinition, writeApp } from './look-fixtures.ts';

function recordsApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-records',
    version: '1.0.0',
    meta: { name: 'Log', description: 'Files entries and says who you are.' },
    uses: { catalogs: { core: CORE } },
    capabilities: {
      log: { contract: 'core:records', description: 'Where entries are filed.', config: { collection: 'entries' } },
      people: { contract: 'core:directory', description: 'Who you are.' },
      web: { contract: 'core:http', description: 'A service.', config: { origin: 'https://api.example.com' } },
    },
    grants: {
      file: { capability: 'log', scopes: ['records.write'], reason: 'Files each entry.' },
      who: { capability: 'people', scopes: ['directory.self'], reason: 'Says who you are.' },
      read: { capability: 'web', scopes: ['http.read'], reason: 'Reads a service.' },
    },
    state: { line: { type: 'string', initial: 'nothing yet', description: 'What happened last.' } },
    actions: {
      add: { description: 'File an entry.', steps: [{ call: 'log.create', with: { fields: { text: 'hello' } }, as: 'r', onError: [{ set: 'state.line', to: '=`log: ${error.message}`' }] }, { set: 'state.line', to: '=has(r.id) ? "filed" : state.line' }] },
      me: { description: 'Say who I am.', steps: [{ call: 'people.me', with: {}, as: 'p', onError: [{ set: 'state.line', to: '=`people: ${error.message}`' }] }, { set: 'state.line', to: '=`you are ${p.name}`' }] },
      fetch: { description: 'Read the service.', steps: [{ call: 'web.get', with: { path: '/x' }, as: 'x', onError: [{ set: 'state.line', to: '=`web: ${error.message}`' }] }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Log',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=state.line' } },
                { control: 'core:button', props: { label: 'Add' }, on: { press: { run: 'add' } } },
                { control: 'core:button', props: { label: 'Me' }, on: { press: { run: 'me' } } },
                { control: 'core:button', props: { label: 'Fetch' }, on: { press: { run: 'fetch' } } },
              ],
            },
          },
        },
      },
    },
  };
}

test('records and the directory answer from memory; the web still fails as unreachable', async (t) => {
  const path = writeApp(t, recordsApp());
  const r = await look({ definition: path }, { now: NOW, people: [{ id: 'ana', name: 'Ana' }], acts: [{ press: 'Add' }, { press: 'Me' }, { press: 'Fetch' }] });
  assert.equal(r.ok, true, lookText(r));
  const text = lookText(r);
  assert.match(r.screens[1]!.text, /"filed"/, r.screens[1]!.text);
  assert.match(r.screens[2]!.text, /"you are Ana"/, r.screens[2]!.text);
  assert.match(r.screens[3]!.text, /web: web\.get failed: the service could not be reached/);
  assert.ok(!r.notes.some((n) => n.startsWith('log ') || n.startsWith('people ')), r.notes.join('\n'));
  assert.ok(r.notes.includes('web reaches a service the sample document does not answer for, so every call to it fails as unreachable'), r.notes.join('\n'));
  assert.ok(r.notes.includes('web.get was called and failed as unreachable, since the sample document does not answer for it'));
  assert.doesNotMatch(text, /log\.create|people\.me/);
});

test('each look has a record store of its own', async (t) => {
  const path = writeApp(t, recordsApp());
  const first = await look({ definition: path }, { now: NOW, acts: [{ press: 'Add' }] });
  const second = await look({ definition: path }, { now: NOW, acts: [{ press: 'Add' }] });
  assert.equal(lookText(first), lookText(second), 'the second look starts from an empty store, as the first did');
});

test('site inspection without its sample: the record store works and no note says it is unreachable', async () => {
  const r = await look({ definition: exampleDefinition('site-inspection'), sample: false }, { now: NOW });
  assert.equal(r.ok, true, r.failure);
  assert.ok(!r.notes.some((n) => n.includes('reports')), r.notes.join('\n'));
  assert.doesNotMatch(lookText(r), /could not be reached/);
});
