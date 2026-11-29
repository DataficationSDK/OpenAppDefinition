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
import { runLook } from '../src/look-run.ts';
import { CORE, NOW, safetyApp, writeApp } from './look-fixtures.ts';

const lines = (text: string): string[] => text.split('\n').filter((l) => l.startsWith('permission: '));
const NOBODY = 'permission: nobody was there to ask for the request tellMe, so what needed it was refused';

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
      tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you each day.', required: false },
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

/** The nagging app with a rule each minute and a button that only counts. */
function minuteApp(): Record<string, unknown> {
  const app = nagApp();
  app['rules'] = { often: { description: 'Each minute.', when: { every: 'PT1M' }, do: [{ set: 'state.n', to: '=state.n + 1' }, { call: 'notify.send', with: { title: 'Hi' }, onError: [] }] } };
  app['state'] = { n: { type: 'integer', initial: 0, scope: 'shared', description: 'Runs.' }, m: { type: 'integer', initial: 0, scope: 'shared', description: 'Presses.' } };
  app['actions'] = { count: { description: 'Counts.', steps: [{ set: 'state.m', to: '=state.m + 1' }] } };
  app['surfaces'] = { visual: { start: 'home', views: { home: { title: 'Nag', body: { control: 'core:stack', children: [
    { control: 'core:text', props: { value: '=`runs ${state.n} presses ${state.m}`' } },
    { control: 'core:button', props: { label: 'Count' }, on: { press: { run: 'count' } } },
  ] } } } } };
  return app;
}

test('nobody to ask is said only on the screen of the act whose need was refused, however many refusals the walk has read', async (t) => {
  const path = writeApp(t, minuteApp());
  // More refusals than a screen reads (2000) before the presses: 22 waits of two hours, each with 120 runs of the rule.
  const acts = [...Array.from({ length: 22 }, () => ({ wait: 'PT2H' })), { press: 'Count' }, { press: 'Count' }];
  const r = await look({ definition: path }, { now: NOW, acts, maxChars: 200_000 });
  assert.equal(r.actsNotTried, undefined, lookText(r));
  const said = r.screens.map((s) => lines(s.text).length);
  assert.deepEqual(said, [0, ...Array.from({ length: 22 }, () => 1), 0, 0], lookText(r));
  assert.match(r.screens[24]!.text, /"runs 2640 presses 2"/);
});

test('the refusals a screen reads are bounded, and those beyond the bound are passed over, never said on a later screen', async (t) => {
  const path = writeApp(t, minuteApp());
  const acts = [{ wait: 'PT30M' }, { press: 'Count' }, { wait: 'PT1M' }, { press: 'Count' }];
  const r = await runLook({ definition: path }, { now: NOW, acts }, { bounds: { deniedRead: 5 } });
  assert.deepEqual(r.screens.map((s) => lines(s.text)), [[], [NOBODY], [], [NOBODY], []], lookText(r));
  assert.match(r.screens[4]!.text, /"runs 31 presses 2"/);
});

test('one act that asks more requests than the host keeps answers for says the first lines and how many more, and the next act says nothing', async (t) => {
  // 410 requests asked by one press: the host keeps 400 answers, a screen prints 6 lines; the rest are counted, those not kept too.
  const n = 410;
  const capabilities: Record<string, unknown> = {};
  const grants: Record<string, unknown> = {};
  const steps: unknown[] = [];
  for (let i = 1; i <= n; i++) {
    capabilities[`n${i}`] = { contract: 'core:notify', description: 'Tells you things.' };
    grants[`g${i}`] = { capability: `n${i}`, scopes: ['notify.self', 'notify.others'], reason: 'Tells you.', required: false };
    steps.push({ call: `n${i}.send`, with: { title: 'Hi' }, onError: [] });
  }
  const app = {
    oad: '0.2',
    id: 'com.example.look-many-asked',
    version: '1.0.0',
    meta: { name: 'Many', description: 'Asks for many things.' },
    uses: { catalogs: { core: CORE } },
    capabilities,
    grants,
    state: { m: { type: 'integer', initial: 0, description: 'Presses.' } },
    actions: { go: { description: 'Sends everything.', steps: [...steps, { set: 'state.m', to: '=state.m + 1' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Many', body: { control: 'core:button', props: { label: 'Go' }, on: { press: { run: 'go' } } } } } } },
  };
  const r = await look({ definition: writeApp(t, app) }, { now: NOW, acts: [{ press: 'Go' }, { press: 'Go' }], maxChars: 200_000 });
  assert.equal(r.actsNotTried, undefined, lookText(r).slice(0, 2000));
  assert.deepEqual(lines(r.screens[1]!.text), [...[1, 2, 3, 4, 5, 6].map((i) => `permission: asked You (local-user) for the request g${i}: allowed`), `permission: and ${n - 6} more`]);
  assert.deepEqual(lines(r.screens[2]!.text), []);
});

test('the lines about permissions of one screen are bounded, with a line that counts the rest', async (t) => {
  // Two requests that cover the one capability a rule needs, nobody there to ask: a line each, or one and the count when the bound is 1.
  const app = minuteApp();
  (app['grants'] as Record<string, unknown>)['tellMeToo'] = { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you too.', required: false };
  const path = writeApp(t, app);
  const both = await look({ definition: path }, { now: NOW, acts: [{ wait: 'PT1M' }] });
  assert.deepEqual(lines(both.screens[1]!.text), [NOBODY, NOBODY.replace('tellMe', 'tellMeToo')]);
  const bounded = await runLook({ definition: path }, { now: NOW, acts: [{ wait: 'PT1M' }] }, { bounds: { permissionLines: 1 } });
  assert.deepEqual(lines(bounded.screens[1]!.text), [NOBODY, 'permission: and 1 more']);
});

test('what the opening needed of a request it did not ask is said on the first screen, in words true of the opening', async (t) => {
  const definition = {
    oad: '0.2',
    id: 'com.example.look-opening',
    version: '1.0.0',
    meta: { name: 'Opening', description: 'Calls notify as it opens.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you things.' } },
    grants: { tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you.', required: false } },
    state: { refused: { type: 'string', initial: 'no', description: 'Whether the call was refused.' } },
    rules: { atOpen: { description: 'As it opens.', when: { lifecycle: 'open' }, do: [{ call: 'notify.send', with: { title: 'Hi' }, onError: [{ set: 'state.refused', to: '=error.code' }] }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Opening', body: { control: 'core:text', props: { value: '=`refused ${state.refused}`' } } } } } },
  };
  const path = writeApp(t, definition);
  const r = await look({ definition: path }, { now: NOW, acts: [] });
  assert.match(r.screens[0]!.text, /"refused grant\.denied"/);
  assert.deepEqual(lines(r.screens[0]!.text), ['permission: the request tellMe was not asked as the app opened, so what needed it then was refused']);
  // Asked at once, nothing is refused and no line is given.
  const asked = await look({ definition: path }, { now: NOW, acts: [], allowOptional: 'at once' });
  assert.deepEqual(lines(asked.screens[0]!.text), []);
});
