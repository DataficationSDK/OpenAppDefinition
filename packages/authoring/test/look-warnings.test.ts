/**
 * A definition that passes its checks with warnings opens, and the text
 * lists the warnings before the screens, as `oad validate` lists them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, here, writeApp } from './look-fixtures.ts';

function timedApp(rules: number): Record<string, unknown> {
  const all: Record<string, unknown> = {};
  for (let i = 0; i < rules; i++) all[`tick${i}`] = { description: 'Counts each day.', when: { every: 'P1D' }, do: [{ set: 'state.n', to: '=state.n + 1' }] };
  return {
    oad: '0.2',
    id: 'com.example.look-warnings',
    version: '1.0.0',
    meta: { name: 'Ticks', description: 'Counts days.' },
    uses: { catalogs: { core: CORE } },
    state: { n: { type: 'integer', initial: 0, description: 'Days counted.' } },
    rules: all,
    surfaces: { visual: { start: 'home', views: { home: { title: 'Ticks', body: { control: 'core:text', props: { value: '=`n ${state.n}`' } } } } } },
  };
}

test('the warnings of the checks are listed before the screens', async (t) => {
  const r = await look({ definition: writeApp(t, timedApp(1)) }, { now: NOW, acts: [] });
  assert.equal(r.ok, true);
  assert.equal(r.warnings?.length, 1);
  assert.equal(r.warnings![0]!.code, 'trigger.noBackground');
  const lines = lookText(r).split('\n');
  const at = lines.indexOf('warnings:');
  assert.ok(at > 0 && at < lines.indexOf('screen 1: opened'), lookText(r));
  assert.match(lines[at + 1]!, /^  warning trigger\.noBackground at \/rules\/tick0[^ ]*: /);
});

test('at most 20 warnings are listed, and a note counts the rest; a definition without warnings lists none', async (t) => {
  const r = await look({ definition: writeApp(t, timedApp(23)) }, { now: NOW, acts: [] });
  assert.equal(r.warnings?.length, 20);
  assert.ok(r.notes.some((n) => /^the checks gave 2[3-9] warnings; the first 20 are listed under warnings and \d+ more are not$/.test(n)), r.notes.join('\n'));
  const clean = await look({ definition: join(here, 'look-apps', 'habits', 'app.oad.json') }, { now: NOW, acts: [] });
  assert.equal(clean.warnings, undefined);
  assert.doesNotMatch(lookText(clean), /\nwarnings:/);
  const small = await look({ definition: writeApp(t, timedApp(23)) }, { now: NOW, acts: [], maxChars: 2000 });
  assert.ok(lookText(small).length <= 2000);
});

test('the head says the checks passed and how many warnings they gave, all of them, also those not listed', async (t) => {
  const one = await look({ definition: writeApp(t, timedApp(1)) }, { now: NOW, acts: [] });
  assert.deepEqual(one.checks, { warnings: 1 });
  assert.equal(lookText(one).split('\n')[1], 'checks: passed, 1 warning');
  const many = await look({ definition: writeApp(t, timedApp(23)) }, { now: NOW, acts: [] });
  assert.ok(many.checks!.warnings >= 23 && many.checks!.warnings > many.warnings!.length, JSON.stringify(many.checks));
  assert.equal(lookText(many).split('\n')[1], `checks: passed, ${many.checks!.warnings} warnings`);
  const clean = await look({ definition: join(here, 'look-apps', 'habits', 'app.oad.json') }, { now: NOW, acts: [] });
  assert.equal(lookText(clean).split('\n')[1], 'checks: passed, no warnings');
  // A definition that fails them has no such line: its diagnostics say why.
  const failed = await look({ definition: writeApp(t, { ...timedApp(1), state: { n: { type: 'nosuchtype', description: 'd' } } }) }, { now: NOW });
  assert.equal(failed.ok, false);
  assert.equal(failed.checks, undefined);
  assert.doesNotMatch(lookText(failed), /^checks:/m);
});
