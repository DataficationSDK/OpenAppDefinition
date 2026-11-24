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
