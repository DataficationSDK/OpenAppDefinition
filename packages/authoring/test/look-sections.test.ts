/**
 * A look at an app whose main sections come from its data: every offered
 * section is listed with an id an act can name, a look with no acts visits
 * the first section a repeated section offers and says how many it left,
 * and an act goes to one of them by its label or its id.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look } from '../src/look.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A chat app with one main section for each of its three channels, in a group, between two sections of its own. */
function channelsApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-sections',
    version: '1.0.0',
    meta: { name: 'Channels', description: 'A chat app whose channels are its main sections.' },
    uses: { catalogs: { core: CORE } },
    types: { Channel: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } } },
    state: {
      channels: {
        type: 'Channel[]',
        initial: [
          { id: 'c1', name: 'General' },
          { id: 'c2', name: 'Random' },
          { id: 'c3', name: 'Dev' },
        ],
        description: 'The channels.',
      },
    },
    surfaces: {
      visual: {
        start: 'activity',
        navigation: [
          { view: 'activity', label: 'Activity' },
          {
            group: 'Channels',
            sections: [
              { each: { in: 'state.channels', as: 'c', key: 'c.id' }, view: 'channel', with: { id: '=c.id' }, label: '=c.name' },
              { view: 'newChannel', label: 'New channel' },
            ],
          },
        ],
        views: {
          activity: { title: 'Activity', body: { control: 'core:text', props: { value: 'Nothing new' } } },
          channel: { title: '=`Channel ${view.id}`', input: { id: { type: 'string' } }, body: { control: 'core:text', props: { value: '=`This is ${view.id}`' } } },
          newChannel: { title: 'New channel', body: { control: 'core:text', props: { value: 'Name the channel' } } },
        },
      },
    },
  };
}

test('every offered section is listed with an id of its own, and a look with no acts visits the first of a repeated section and says how many it left', async (t) => {
  const r = await look({ definition: writeApp(t, channelsApp()) }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.notes));
  assert.deepEqual(r.sections.map((s) => s.label), ['Activity', 'General', 'Random', 'Dev', 'New channel']);
  // A section that is not repeated and opens without input is named by its view; the others by ids of their own.
  assert.equal(r.sections[0]!.id, 'activity');
  assert.equal(r.sections[4]!.id, 'newChannel');
  const repeated = r.sections.slice(1, 4).map((s) => s.id);
  assert.equal(new Set(repeated).size, 3);
  for (const id of repeated) assert.notEqual(id, 'channel');
  assert.deepEqual(r.screens.map((s) => s.after), ['opened', 'section "General"', 'section "New channel"']);
  assert.deepEqual(r.screens.map((s) => s.problems), [[], [], []]);
  assert.match(r.screens[1]!.text, /This is c1/);
  assert.ok(r.notes.some((n) => /^2 more sections offered for the items of a list were not visited/.test(n)), JSON.stringify(r.notes));
});

test('an act goes to one of the sections a repeated section offers by its label or by its id, and a view several of them share names none', async (t) => {
  const path = writeApp(t, channelsApp());
  const listed = await look({ definition: path }, { now: NOW, acts: [] });
  const dev = listed.sections.find((s) => s.label === 'Dev')!.id;
  const r = await look({ definition: path }, { now: NOW, acts: [{ section: 'Random' }, { section: dev }, { section: 'newChannel' }, { section: 'channel' }, { section: 'Activity' }] });
  assert.deepEqual(r.screens.slice(1, 4).map((s) => s.problems), [[], [], []]);
  assert.match(r.screens[1]!.text, /This is c2/);
  assert.match(r.screens[2]!.text, /This is c3/);
  assert.match(r.screens[3]!.text, /Name the channel/);
  assert.match(r.screens[4]!.problems[0]!, /^"channel" names 3 sections; nothing was chosen$/);
  // An act that could not be done ends the walk.
  assert.equal(r.screens.length, 5);
  assert.equal(r.actsNotTried, 1);
});
