/**
 * Looking at the examples and at small apps: every section of every
 * example, declining a request, a member's screen, a node that draws as an
 * error, a definition that fails its checks, text cleaned for a terminal,
 * and the same text for the same look.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { look, lookText } from '../src/look.ts';
import { CORE, EXAMPLES, NOW, brokenApp, exampleDefinition, exampleSource, tripSavingsWithFixedBank, writeApp } from './look-fixtures.ts';

for (const name of EXAMPLES) {
  test(`${name} looks without a problem line and shows every section`, async () => {
    const r = await look(exampleSource(name), { now: NOW });
    assert.equal(r.ok, true, r.failure);
    assert.deepEqual(
      r.screens.flatMap((s) => s.problems),
      [],
    );
    assert.ok(r.screens.length >= 1);
    assert.equal(r.screens[0]!.after, 'opened');
    // The opened screen shows the first section; every other section has a screen of its own, once.
    const shown = r.screens.slice(1).map((s) => s.after);
    assert.deepEqual(shown, r.sections.slice(1).map((s) => `section "${s.label}"`));
    for (const [i, s] of r.sections.entries()) assert.match(r.screens[i]!.text, new RegExp(`\\*"${s.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    assert.ok(r.app !== undefined && r.app.id.startsWith('com.example.'));
    assert.ok(!r.notes.some((n) => n.includes('time limit') || n.includes('come to rest') || n.includes('maxChars')), r.notes.join('\n'));
  });
}

test('the first screen of trip savings, as one text', async () => {
  const text = lookText(await look(tripSavingsWithFixedBank(), { now: NOW }));
  const lines = text.split('\n');
  assert.equal(lines[0], 'app com.example.trip-savings 1.0.0 "Trip savings"');
  assert.equal(lines[1], 'checks: passed, no warnings');
  assert.equal(lines[2], 'looking as: local-user "You", the owner, who holds every role');
  assert.equal(lines[3], `clock: ${NOW}, time zone UTC, moved only by a wait act`);
  assert.equal(lines[4], 'asked:');
  // The bank answers from sample data and the notices stay in the app: neither is asked.
  assert.equal(lines[5], '  readSavingsDeposits (required): given without asking');
  // The bank's catalog is not the core catalog: its words are quoted, and the request is titled by its name in the definition.
  assert.equal(lines[6], '    "Read Savings Deposits" ("Bank", as the app calls it)');
  assert.match(lines[7]!, /^ {4}In the words of its catalog: "See transactions on your connected accounts[^"]*"$/);
  assert.ok(lines.includes('  progressNotices (optional): given without asking'), 'notices shown inside the app are given as it opens');
  assert.ok(lines.includes('sections: none'));
  const at = lines.indexOf('screen 1: opened');
  assert.deepEqual(lines.slice(at + 1, at + 4), ['  view home "Your savings"', '  design org.openappdefinition.design.default 0.2.0', '  - generic (stack)']);
  assert.ok(lines.includes('      - group (stat) "Saved so far" value 2039.52 (currency USD)'));
  assert.ok(text.endsWith('\n'));
});

/** An app with a required request and an optional one that are both asked: running while it is closed, and notifying other people. */
function askingApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-declines',
    version: '1.0.0',
    meta: { name: 'Reminders', description: 'Reminds people.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells people things.', required: false }, clock: { contract: 'core:scheduler', description: 'Runs the app while it is closed.' } },
    grants: {
      unattended: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Reminds people while the app is closed.' },
      tellOthers: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you and the others.', required: false },
    },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Reminders', body: { control: 'core:text', props: { value: '=grants.tellOthers.held ? "Telling others" : "Telling nobody"' } } } } } },
  };
}

test('declining an optional request shows the app without it; declining a required one keeps it closed', async (t) => {
  const path = writeApp(t, askingApp());
  const without = await look({ definition: path }, { now: NOW, decline: ['tellOthers'], allowOptional: 'at once' });
  assert.equal(without.ok, true);
  assert.deepEqual(without.asked.map((a) => [a.key, a.required, a.answer]), [['unattended', true, 'allowed'], ['tellOthers', false, 'declined']]);
  assert.deepEqual(without.screens[0]!.problems, []);
  assert.match(without.screens[0]!.text, /"Telling nobody"/);

  const closed = await look({ definition: path }, { now: NOW, decline: ['unattended', 'noSuchRequest'] });
  assert.equal(closed.ok, false);
  assert.match(closed.failure!, /^The app could not be loaded: /);
  assert.deepEqual(closed.asked.map((a) => [a.key, a.answer]), [['unattended', 'declined'], ['tellOthers', 'not asked']]);
  assert.deepEqual(closed.screens, []);
  assert.ok(closed.notes.includes('decline names noSuchRequest, which this app does not ask for'));
});

test("as shows a member's screen where it differs from the owner's", async () => {
  const people = [{ id: 'maria', name: 'Maria' }, { id: 'dev', name: 'Dev' }, { id: 'fin', name: 'Fin', roles: ['finance'] }];
  const owner = await look({ definition: exampleDefinition('purchase-approval') }, { now: NOW, people });
  const dev = await look({ definition: exampleDefinition('purchase-approval') }, { now: NOW, people, as: 'dev' });
  const fin = await look({ definition: exampleDefinition('purchase-approval') }, { now: NOW, people, as: 'fin' });
  assert.deepEqual(owner.sections.map((s) => s.id), ['home', 'finance'], 'the owner holds every role');
  assert.deepEqual(dev.sections.map((s) => s.id), ['home'], 'a member without the finance role has no finance section');
  assert.deepEqual(fin.sections.map((s) => s.id), ['home', 'finance']);
  assert.equal(dev.screens.length, 1);
  assert.deepEqual([...owner.screens, ...dev.screens, ...fin.screens].flatMap((s) => s.problems), []);
  const refused = await look({ definition: exampleDefinition('purchase-approval') }, { now: NOW, people: [{ id: 'maria', roles: [] }, { id: 'fin', roles: ['finance'] }], as: 'fin' });
  assert.equal(refused.ok, false);
  // Refused before anything opens, in the words of the reference host's own check of the people.
  assert.match(refused.failure!, /^fin is given the role finance, which the owner, maria, does not hold: a member's roles come from the owner's\. /);
});

test('a node that draws as an error gives its problem line, and so does a handler that fails', async (t) => {
  const r = await look({ definition: writeApp(t, brokenApp()) }, { now: NOW, acts: [{ press: 'Refuse' }] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.screens[0]!.problems, ['note (placeholder) stands in for org.openappdefinition.core:text, which could not be drawn: the required prop "value" has no value']);
  assert.ok(r.screens[1]!.problems.includes('button (button) "Refuse" shows an error in the app\'s words: "This always fails."'), r.screens[1]!.problems.join('\n'));
});

test('a definition that fails its checks is not run, and its diagnostics are given as oad validate gives them', async (t) => {
  const definition = brokenApp();
  definition['id'] = 'Not An Id';
  const r = await look({ definition: writeApp(t, definition) }, { now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.failure, undefined);
  assert.equal(r.app, undefined);
  const d = r.diagnostics as { code: string; severity: string; pointer: string }[];
  assert.ok(d.some((x) => x.code === 'schema.invalid' && x.severity === 'error' && x.pointer === '/id'));
  assert.deepEqual(r.screens, []);
  assert.match(lookText(r), /^not opened: the definition does not pass its checks\ndiagnostics:\n {2}error schema\.invalid at \/id: /);

  const missing = await look({ definition: '/no/such/folder/app.oad.json' }, { now: NOW });
  assert.equal(missing.ok, false);
  assert.equal(missing.failure, 'The definition file app.oad.json does not exist.');

  // A file that is not JSON is named by its path in the app's folder, and nothing of its content is quoted.
  const app = writeApp(t, brokenApp(), undefined);
  const secret = app.replace(/app\.oad\.json$/, 'secret.txt');
  writeFileSync(secret, 'password: hunter2\n');
  const notJson = await look({ definition: app, sample: secret }, { now: NOW });
  assert.equal(notJson.ok, false);
  assert.equal(notJson.failure, 'The sample document secret.txt is not valid JSON.');
  assert.doesNotMatch(lookText(notJson), /hunter2/);
  // A sample outside the app's folder is not read at all.
  const outside = await look({ definition: exampleDefinition('trip-savings'), sample: secret }, { now: NOW });
  assert.equal(outside.failure, "The sample document secret.txt lies outside the app's folder, so it was not read.");
});

test('text from the definition is cleaned of control characters', async (t) => {
  const definition = brokenApp();
  (definition['meta'] as Record<string, unknown>)['name'] = 'Bro\u001b[31mken\u0007 ‮app';
  const view = (definition['surfaces'] as { visual: { views: { home: { title: string; body: { children: unknown[] } } } } }).visual.views.home;
  view.title = 'Line one\nline two\u001b[2J';
  view.body.children.push({ control: 'core:button', props: { label: 'Press\u0000 me\r\n' }, on: { press: { run: 'refuse' } } });
  const r = await look({ definition: writeApp(t, definition) }, { now: NOW, acts: [{ press: 'Press me' }] });
  const text = lookText(r);
  // Only line ends remain of everything below a space, and nothing that turns text around.
  assert.doesNotMatch(text.replace(/\n/g, ''), /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/);
  assert.ok(text.includes('app com.example.look-broken 1.0.0 "Broken app"'));
  // The presenter's outline quotes texts as JSON, so a control character there is already written out.
  assert.ok(text.includes('view home "Line one\\nline two\\u001b[2J"'));
  assert.deepEqual(r.screens[1]!.problems.filter((p) => p.startsWith('nothing called')), [], 'the button is pressed by the name a person reads');
});

test('the same look twice gives the same text when now is given', async () => {
  const options = { now: NOW, acts: [{ press: 'Add cash' }, { set: 'Amount', value: 40 }, { press: 'Add' }, { press: '2026-11-13' }] };
  const first = lookText(await look({ definition: exampleDefinition('trip-savings') }, options));
  const second = lookText(await look({ definition: exampleDefinition('trip-savings') }, options));
  assert.equal(first, second);
  const later = lookText(await look({ definition: exampleDefinition('trip-savings') }, { ...options, now: '2026-12-13T12:00:00Z' }));
  assert.notEqual(first, later, 'the clock is the one given');
});

test('an app with no visual surface says there is nothing to look at', async (t) => {
  const r = await look(
    {
      definition: writeApp(t, {
        oad: '0.2',
        id: 'com.example.look-agent-only',
        version: '1.0.0',
        meta: { name: 'Quiet', description: 'Only for agents.' },
        uses: { catalogs: { core: CORE } },
        state: { n: { type: 'integer', initial: 0, description: 'A number.' } },
        actions: { bump: { description: 'Add one.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } },
        surfaces: { agent: { instructions: 'Use bump.' } },
      }),
    },
    { now: NOW },
  );
  assert.equal(r.ok, false);
  assert.equal(r.failure, 'The app declares no visual surface, so there is no screen to look at.');
});
