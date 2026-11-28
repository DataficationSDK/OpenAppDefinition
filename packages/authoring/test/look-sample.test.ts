/**
 * A sample document answers every operation of a capability it names but
 * those that are the person's to complete: a look answers those as
 * cancelled, whatever the sample says, and a note names each such entry.
 * An entry for a capability the app does not use, or for an operation its
 * contract does not have, is named too. The look reads and accepts no file.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** An app that asks the person to choose a file, then reads it as records and counts them. */
function fileApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-sample',
    version: '1.0.0',
    meta: { name: 'Members', description: 'Loads members from a file.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { files: { contract: 'core:files', description: 'Choose a file and read it.' } },
    grants: { chooseFile: { capability: 'files', scopes: ['files.pick', 'files.read'], operations: ['pick', 'read'], reason: 'Read the file you choose.' } },
    state: { count: { type: 'integer', initial: 0, description: 'Rows read.' } },
    actions: {
      load: {
        description: 'Choose a file and count its rows.',
        steps: [
          { call: 'files.pick', with: { accept: ['text'] }, as: 'picked' },
          { if: 'size(picked) == 0', then: [{ return: null }] },
          { call: 'files.read', with: { file: '=picked[0]', as: 'records' }, as: 'rows' },
          { set: 'state.count', to: '=size(rows)' },
        ],
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Members',
            body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: '=`rows ${state.count}`' } }, { control: 'core:button', props: { label: 'Load' }, on: { press: { run: 'load' } } }] },
          },
        },
      },
    },
  };
}

const PICK = 'the sample document answers files.pick, which a look does not use: it asks the person to choose files, and a look answers every such step as cancelled; and a file the look did not issue is refused';

test('a sample that answers choosing a file is named in a note, and the look answers the choice as cancelled', async (t) => {
  const sample = { files: { pick: [{ id: 'f1', name: 'members.csv', mediaType: 'text/csv', size: 10 }], read: [{ Name: 'Ana' }] } };
  const r = await look({ definition: writeApp(t, fileApp(), sample) }, { now: NOW, acts: [{ press: 'Load' }] });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  assert.ok(r.notes.includes(PICK), r.notes.join('\n'));
  assert.ok(r.notes.includes('the app asked the person to choose files; a look answers every such step as cancelled'));
  assert.match(r.screens[1]!.text, /"rows 0"/, 'no file was read');
  // The sample's answer to reading is one a look can give, so it is not named.
  assert.ok(!r.notes.some((n) => n.includes('files.read')), r.notes.join('\n'));
  assert.match(lookText(r), new RegExp(`\\n {2}- ${PICK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`));
});

test('an entry for a capability the app does not use, or an operation its contract does not have, is named; answers for one person are looked at too', async (t) => {
  const sample = { weather: { today: { sky: 'clear' } }, files: { open: 'x' }, $person: { 'local-user': { files: { pick: [] } } } };
  const r = await look({ definition: writeApp(t, fileApp(), sample) }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  assert.ok(r.notes.includes('the sample document answers for weather, which the app does not use, so a look never asks it'), r.notes.join('\n'));
  assert.ok(r.notes.includes('the sample document answers files.open, an operation the contract of files does not have, so a look never asks it'), r.notes.join('\n'));
  assert.ok(r.notes.includes(PICK), 'the answer for one person is named as well');
});

test('a sample whose every entry a look uses gives no such note', async (t) => {
  const r = await look({ definition: writeApp(t, fileApp(), { files: { read: [] } }) }, { now: NOW });
  assert.equal(r.ok, true);
  assert.ok(!r.notes.some((n) => n.startsWith('the sample document answers')), r.notes.join('\n'));
});

test('an operation a part answers from the same alias as the app, by another contract, is not said to be unused', async (t) => {
  // The app's svc finds where you are; its part's svc is a web service. A part with no entry of its own answers from the alias.
  const root = {
    oad: '0.2',
    id: 'com.example.look-sample-root',
    version: '1.0.0',
    meta: { name: 'Root', description: 'Uses a part.' },
    uses: { catalogs: { core: CORE }, definitions: { inner: { id: 'com.example.look-sample-inner', version: '^1.0.0', source: './inner.oad.json' } } },
    capabilities: { svc: { contract: 'core:location', description: 'Where you are.' } },
    grants: { where: { capability: 'svc', scopes: ['location.current'], reason: 'Shows where you are.', required: false } },
    parts: { inner: { definition: 'inner' } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Root', body: { control: 'core:text', props: { value: 'Root' } } } } } },
  };
  const inner = {
    oad: '0.2',
    id: 'com.example.look-sample-inner',
    version: '1.0.0',
    meta: { name: 'Inner', description: 'A part.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { svc: { contract: 'core:http', description: 'A web service.', config: { origin: 'https://api.example.com' } } },
    grants: { web: { capability: 'svc', scopes: ['http.read'], reason: 'Reads the service.' } },
  };
  const path = writeApp(t, root, { svc: { get: { status: 200, headers: {}, body: {} }, current: { latitude: 0, longitude: 0 }, open: 'x' } });
  writeFileSync(join(dirname(path), 'inner.oad.json'), JSON.stringify(inner));
  const r = await look({ definition: path }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  // The host's own check of the sample speaks of each contract on its own; the look's note says what a look asks.
  assert.ok(!r.notes.some((n) => n.startsWith('the sample document answers svc.get')), r.notes.join('\n'));
  assert.ok(!r.notes.some((n) => n.startsWith('the sample document answers svc.current')), r.notes.join('\n'));
  // An operation neither contract has is still named.
  assert.ok(r.notes.includes('the sample document answers svc.open, an operation the contract of svc does not have, so a look never asks it'), r.notes.join('\n'));
});

test('a part answers from its dotted entry only when that entry is an object, in the document or in any person\'s, as the host finds it', async (t) => {
  // The part's own entry is not an object, so the part answers from the alias, as the host's sample provider decides.
  const root = {
    oad: '0.2',
    id: 'com.example.look-sample-root',
    version: '1.0.0',
    meta: { name: 'Root', description: 'Uses a part.' },
    uses: { catalogs: { core: CORE }, definitions: { inner: { id: 'com.example.look-sample-inner', version: '^1.0.0', source: './inner.oad.json' } } },
    capabilities: { svc: { contract: 'core:location', description: 'Where you are.' } },
    grants: { where: { capability: 'svc', scopes: ['location.current'], reason: 'Shows where you are.', required: false } },
    parts: { inner: { definition: 'inner' } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Root', body: { control: 'core:text', props: { value: 'Root' } } } } } },
  };
  const inner = {
    oad: '0.2',
    id: 'com.example.look-sample-inner',
    version: '1.0.0',
    meta: { name: 'Inner', description: 'A part.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { svc: { contract: 'core:http', description: 'A web service.', config: { origin: 'https://api.example.com' } } },
    grants: { web: { capability: 'svc', scopes: ['http.read'], reason: 'Reads the service.' } },
  };
  const path = writeApp(t, root, { 'inner.svc': 'not an object', svc: { get: { status: 200, headers: {}, body: {} }, current: { latitude: 0, longitude: 0 } } });
  writeFileSync(join(dirname(path), 'inner.oad.json'), JSON.stringify(inner));
  const r = await look({ definition: path }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  assert.ok(!r.notes.some((n) => n.startsWith('the sample document answers svc.get')), r.notes.join('\n'));
});

/** An app that lists the open tickets of a help desk and shows how many it found. */
function ticketsApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-tickets',
    version: '1.0.0',
    meta: { name: 'Open tickets', description: 'Lists the open tickets.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { helpdesk: { contract: 'core:records', description: 'The help desk.', config: { collection: 'tickets' } } },
    grants: { read: { capability: 'helpdesk', scopes: ['records.read'], reason: 'List the tickets.' } },
    state: {
      open: {
        type: 'core:RecordPage',
        description: 'The open tickets.',
        source: { call: 'helpdesk.list', with: { filter: [{ field: 'status', op: 'eq', value: 'open' }] } },
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: { home: { title: 'Tickets', body: { control: 'core:text', props: { value: '=`open ${size(default(state.open.items, []))}`' } } } },
      },
    },
  };
}

const TICKETS = [
  { id: 'T-1', subject: 'Printer jams', status: 'open' },
  { id: 'T-2', subject: 'Refund', status: 'solved' },
  { id: 'T-3', subject: 'Login loops', status: 'open' },
];

const FIXED_READS =
  'the sample document answers helpdesk.list, helpdesk.count with fixed outputs, which come back the same whatever the filter, order or page asks, so narrowing, sorting and paging change nothing; give the records the collection holds as helpdesk.$records instead, a list of records, and every read answers from them, as the guide topic "sample-data" shows';

test('a fixed output for a read of a records capability is named, with how to give the records instead', async (t) => {
  const r = await look({ definition: writeApp(t, ticketsApp(), { helpdesk: { list: { items: TICKETS, next: null }, count: { count: 3 } } }) }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  assert.ok(r.notes.includes(FIXED_READS), r.notes.join('\n'));
  assert.match(r.screens.at(-1)!.text, /"open 3"/, 'the fixed page, whatever the filter');
});

test('records given under $records answer the reads truly, and are not named in a note', async (t) => {
  const r = await look({ definition: writeApp(t, ticketsApp(), { helpdesk: { $records: TICKETS } }) }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics ?? r.failure));
  assert.ok(!r.notes.some((n) => n.includes('$records') || n.includes('helpdesk')), r.notes.join('\n'));
  assert.match(r.screens.at(-1)!.text, /"open 2"/, 'the filter is followed');
});
