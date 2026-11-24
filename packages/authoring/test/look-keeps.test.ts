/**
 * The text says what the app keeps and for whom: one line for each stored
 * entry of the definition, in plain words.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, here, writeApp } from './look-fixtures.ts';

function keepsOf(text: string): string[] {
  const lines = text.split('\n');
  const at = lines.indexOf('keeps:');
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith('  ')) break;
    out.push(l);
  }
  return out;
}

test('chores and habits: the lists are kept for everyone, or for each person', async () => {
  const chores = await look({ definition: join(here, 'look-apps', 'chores', 'app.oad.json') }, { now: NOW, acts: [] });
  const text = lookText(chores);
  assert.deepEqual(keepsOf(text), ['  chores: one list for everyone', '  housemates: one list for everyone']);
  assert.match(text, /\nsections: none\nkeeps:\n/, 'it comes after the sections');
  assert.deepEqual(chores.keeps, [
    { name: 'chores', scope: 'shared', list: true },
    { name: 'housemates', scope: 'shared', list: true },
  ]);
  const habits = await look({ definition: join(here, 'look-apps', 'habits', 'app.oad.json') }, { now: NOW, acts: [] });
  assert.deepEqual(keepsOf(lookText(habits)), ['  habits: each person has their own']);
});

function storeApp(extra: number): Record<string, unknown> {
  const state: Record<string, unknown> = {
    goal: { type: 'integer', initial: 3, description: 'A goal.' },
    total: { type: 'integer', initial: 0, scope: 'shared', description: 'A total.' },
    tags: { type: 'string[]', initial: [], scope: 'device', description: 'Tags.' },
    draft: { type: 'string?', scope: 'session', description: 'A draft.' },
    twice: { type: 'integer', derive: 'state.goal * 2', description: 'Derived.' },
  };
  for (let i = 0; i < extra; i++) state[`entry${i}`] = { type: 'integer', initial: i, description: 'One more.' };
  return {
    oad: '0.2',
    id: 'com.example.look-keeps',
    version: '1.0.0',
    meta: { name: 'Keeps', description: 'Keeps things.' },
    uses: { catalogs: { core: CORE } },
    state,
    surfaces: {
      visual: {
        start: 'home',
        views: { home: { title: 'Home', state: { typing: { type: 'string?', description: 'View state.' } }, body: { control: 'core:text', props: { value: '=`goal ${state.goal}`' } } } },
      },
    },
  };
}

test('every scope in plain words; derived entries and view state are not listed; at most 30 lines and a count of the rest', async (t) => {
  const r = await look({ definition: writeApp(t, storeApp(0)) }, { now: NOW, acts: [] });
  assert.deepEqual(keepsOf(lookText(r)), [
    '  goal: each person has their own',
    '  total: one value for everyone',
    '  tags: each person has their own on each device',
    '  draft: kept for the session only, gone when it ends',
  ]);
  const many = await look({ definition: writeApp(t, storeApp(31)) }, { now: NOW, acts: [] });
  const lines = keepsOf(lookText(many));
  assert.equal(lines.length, 31);
  assert.equal(lines[30], '  and 5 more');
  assert.equal(many.keeps!.length, 30);
  assert.equal(many.keepsBeyond, 5);
  // Within the smallest budget, the keeps are cut and counted too.
  const small = await look({ definition: writeApp(t, storeApp(31)) }, { now: NOW, acts: [], maxChars: 2000 });
  assert.ok(lookText(small).length <= 2000, String(lookText(small).length));
});
