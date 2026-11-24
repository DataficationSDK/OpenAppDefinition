/**
 * A permission an act asks for is said on the screen of that act: which
 * request, of whom, and how the look answered it (allowed, or declined by
 * the decline option), one line each; and a request nobody was there to ask
 * (a rule needed it during a wait and was refused) is said on the screen of
 * that wait. What the opening asked stays under asked in the head.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import { CORE, NOW, safetyApp, writeApp } from './look-fixtures.ts';

const lines = (text: string): string[] => text.split('\n').filter((l) => l.startsWith('permission: '));

test('the screen of an act that asked for a permission says what was asked, of whom, and the answer', async (t) => {
  const path = writeApp(t, safetyApp());
  const allowed = await look({ definition: path }, { now: NOW, acts: [{ press: 'Notify' }, { press: 'Notify' }] });
  assert.deepEqual(lines(allowed.screens[0]!.text), [], 'the opening is said under asked');
  assert.deepEqual(lines(allowed.screens[1]!.text), ['permission: asked You (local-user) for the request tellMe: allowed']);
  assert.deepEqual(lines(allowed.screens[2]!.text), [], 'a request once answered is not asked again');
  assert.match(lookText(allowed), /\nscreen 2: press "Notify"\n[\s\S]*\n {2}permission: asked You \(local-user\) for the request tellMe: allowed\n/);
  const declined = await look({ definition: path }, { now: NOW, decline: ['tellMe'], acts: [{ press: 'Notify' }] });
  assert.deepEqual(lines(declined.screens[1]!.text), ['permission: asked You (local-user) for the request tellMe: declined, as the decline option says']);
  // With show "last", a screen not printed keeps its line too.
  const last = await look({ definition: path }, { now: NOW, show: 'last', acts: [{ press: 'Notify' }, { press: 'Notify' }] });
  assert.deepEqual(lines(last.screens[1]!.text), ['permission: asked You (local-user) for the request tellMe: allowed']);
});

/** A daily rule that sends a notification under an optional request nobody asked. */
function nagApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-asked',
    version: '1.0.0',
    meta: { name: 'Nag', description: 'Reminds you each day.' },
    uses: { catalogs: { core: CORE } },
    capabilities: {
      notify: { contract: 'core:notify', description: 'Tells you things.' },
      clock: { contract: 'core:scheduler', description: 'Runs the app while it is closed.' },
    },
    grants: {
      tellMe: { capability: 'notify', scopes: ['notify.self'], reason: 'Tells you each day.', required: false },
      unattended: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Reminds you while the app is closed.' },
    },
    state: { n: { type: 'integer', initial: 0, scope: 'shared', description: 'Days counted.' } },
    rules: { daily: { description: 'Each day.', when: { every: 'P1D' }, do: [{ set: 'state.n', to: '=state.n + 1' }, { call: 'notify.send', with: { title: 'Daily reminder' }, onError: [] }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Nag', body: { control: 'core:text', props: { value: '=`count ${state.n}`' } } } } } },
  };
}

test('a request nobody was there to ask is said on the screen of the wait that needed it', async (t) => {
  const path = writeApp(t, nagApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ wait: 'P3D' }, { wait: 'P1D' }] });
  assert.equal(r.ok, true, lookText(r));
  assert.match(r.screens[1]!.text, /"count 3"/);
  assert.deepEqual(lines(r.screens[1]!.text), ['permission: nobody was there to ask for the request tellMe, so what needed it was refused']);
  assert.deepEqual(lines(r.screens[2]!.text), ['permission: nobody was there to ask for the request tellMe, so what needed it was refused'], 'refused again on the next wait');
  // Allowed as the app opens, nothing is refused.
  const allowed = await look({ definition: path }, { now: NOW, acts: [{ wait: 'P3D' }], allowOptional: 'at once' });
  assert.deepEqual(lines(allowed.screens[1]!.text), []);
});
