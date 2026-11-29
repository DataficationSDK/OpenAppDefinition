/**
 * The notes say what each notification the app sent said, to whom it went
 * when that was not the person looking, and which were refused for want of
 * a permission.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { CORE, NOW, here, safetyApp, writeApp } from './look-fixtures.ts';

const CONVERTER = join(here, 'look-apps', 'converter', 'app.oad.json');

test('the converter: both notifications are said with their title and body', async () => {
  const r = await look({ definition: CONVERTER }, { now: NOW, acts: [{ set: 'Alert me above (euros per dollar)', value: 0.95 }, { press: 'Set alert' }] });
  assert.equal(r.ok, true, lookText(r));
  const sent = r.notes.filter((n) => n.startsWith('the app sent a notification'));
  assert.deepEqual(sent, [
    'the app sent a notification titled "Rate alert is on", saying "You will be told when 1 US dollar buys more than 0.95 euros."',
    'the app sent a notification titled "1 US dollar is now 0.9512 euros", saying "That is above the 0.95 you chose."',
  ]);
  assert.ok(r.notes.includes('a look keeps the 2 notifications in memory, and nobody received them'));
});

test('a notification refused for want of a permission is said as refused, with the key of the request', async (t) => {
  const r = await look({ definition: writeApp(t, safetyApp()) }, { now: NOW, decline: ['tellMe'], acts: [{ press: 'Notify' }] });
  assert.ok(r.notes.includes('a notification titled "Done" was refused for want of a permission: the request tellMe would cover it'), r.notes.join('\n'));
  assert.ok(!r.notes.some((n) => n.startsWith('the app sent')));
});

function messagesApp(): Record<string, unknown> {
  const long = 'x'.repeat(300);
  return {
    oad: '0.2',
    id: 'com.example.look-messages',
    version: '1.0.0',
    meta: { name: 'Messages', description: 'Sends messages.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells people things.' } },
    grants: { tell: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells people things.' } },
    state: { n: { type: 'integer', initial: 0, description: 'Sent so far.' } },
    actions: {
      me: { description: 'Tells me.', steps: [{ set: 'state.n', to: '=state.n + 1' }, { call: 'notify.send', with: { title: '=`Note ${state.n}`', body: `notes: ${long}` } }] },
      ana: { description: 'Tells Ana.', steps: [{ call: 'notify.sendTo', with: { to: 'ana', title: 'For Ana' } }] },
      bob: { description: 'Tells Bob.', steps: [{ call: 'notify.sendTo', with: { to: 'bob', title: 'For Bob' } }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Messages',
            body: { control: 'core:stack', children: [{ control: 'core:button', props: { label: 'Me' }, on: { press: { run: 'me' } } }, { control: 'core:button', props: { label: 'Ana' }, on: { press: { run: 'ana' } } }, { control: 'core:button', props: { label: 'Bob' }, on: { press: { run: 'bob' } } }] },
          },
        },
      },
    },
  };
}

test('at most 10 notifications are said, cleaned and cut, with a count of the rest; one to someone else says to whom', async (t) => {
  const acts: LookAct[] = [{ press: 'Ana' }, ...Array.from({ length: 11 }, () => ({ press: 'Me' })), { as: 'ana' }, { press: 'Ana' }, { press: 'Bob' }];
  const r = await look({ definition: writeApp(t, messagesApp()) }, { now: NOW, people: [{ id: 'olu', name: 'Olu' }, { id: 'ana', name: 'Ana' }], acts });
  assert.equal(r.ok, true, lookText(r));
  const sent = r.notes.filter((n) => n.startsWith('the app sent a notification'));
  assert.equal(sent.length, 10, lookText(r));
  // A name the people option gives is quoted, as any text the caller chose.
  assert.equal(sent[0], 'the app sent a notification titled "For Ana", to "Ana" (ana)');
  assert.match(sent[1]!, /^the app sent a notification titled "Note 1", saying "notes: x+\.\.\."$/);
  assert.ok(sent[1]!.length < 260, 'the body is cut at 200 characters');
  assert.ok(r.notes.includes('and 3 more notifications; the first 10 are listed'), r.notes.join('\n'));
  assert.ok(r.notes.includes('a look keeps the 13 notifications in memory, and nobody received them'));
  assert.doesNotMatch(lookText(r), /\nnotes: x/);
  // A notification to someone who is not one of the look's people is refused, and reaches nobody.
  assert.match(r.screens[15]!.problems[0]!, /^pressing "Bob" was refused: /);
  assert.ok(!r.notes.some((n) => n.includes('For Bob')));
});

test('optional requests nobody was asked are named in one note that says when they would be asked', async (t) => {
  const quiet = await look({ definition: CONVERTER }, { now: NOW, acts: [] });
  // Its alerts are notices shown inside the app, given without asking; running while it is closed is asked.
  const note = 'the optional request checkWhileClosed was never asked: nothing done in this look needed it; only something a person does brings the question; what a rule or a schedule would do with it is refused until then';
  assert.ok(quiet.notes.includes(note), quiet.notes.join('\n'));
  const asked = await look({ definition: CONVERTER }, { now: NOW, acts: [{ set: 'Alert me above (euros per dollar)', value: 0.95 }, { press: 'Set alert' }] });
  assert.ok(!asked.notes.some((n) => n.includes('never asked')), asked.notes.join('\n'));
  const path = writeApp(t, safetyApp());
  const one = await look({ definition: path }, { now: NOW, decline: ['tellMe'], acts: [{ press: 'Notify' }] });
  assert.ok(one.notes.includes('the optional request wakeMe was never asked: nothing done in this look needed it; only something a person does brings the question; what a rule or a schedule would do with it is refused until then'), one.notes.join('\n'));
  const all = await look({ definition: path }, { now: NOW, allowOptional: 'at once' });
  assert.ok(!all.notes.some((n) => n.includes('never asked')));
});

/** A daily rule that sends the same notification under an optional request, with a permission to run unattended, and an optional request nothing uses. */
function nagApp(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-nag',
    version: '1.0.0',
    meta: { name: 'Nag', description: 'Reminds you each day.' },
    uses: { catalogs: { core: CORE } },
    capabilities: {
      notify: { contract: 'core:notify', description: 'Tells you things.' },
      clock: { contract: 'core:scheduler', description: 'Runs the app while it is closed.' },
      web: { contract: 'core:http', description: 'A weather service.', config: { origin: 'https://api.example.com' } },
    },
    grants: {
      tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you each day.', required: false },
      unattended: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Reminds you while the app is closed.' },
      weather: { capability: 'web', scopes: ['http.read'], reason: 'Reads the weather.', required: false },
    },
    state: { n: { type: 'integer', initial: 0, scope: 'shared', description: 'Days counted.' } },
    rules: { daily: { description: 'Each day.', when: { every: 'P1D' }, do: [{ set: 'state.n', to: '=state.n + 1' }, { call: 'notify.send', with: { title: 'Daily reminder' }, onError: [] }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Nag', body: { control: 'core:text', props: { value: '=`count ${state.n}`' } } } } } },
  };
}

test('a request a schedule needed and was refused for is not said to be needed by nothing, and repeats are counted', async (t) => {
  const path = writeApp(t, nagApp());
  const r = await look({ definition: path }, { now: NOW, acts: [{ wait: 'P3D' }] });
  assert.equal(r.ok, true, lookText(r));
  assert.match(r.screens[1]!.text, /"count 3"/);
  assert.ok(r.notes.includes('a notification titled "Daily reminder" was refused for want of a permission: the request tellMe would cover it (3 times)'), r.notes.join('\n'));
  assert.ok(r.notes.includes('the optional request tellMe was never asked: a rule or a schedule needed it during this look and was refused; only something a person does brings the question'), r.notes.join('\n'));
  assert.ok(r.notes.includes('the optional request weather was never asked: nothing done in this look needed it; only something a person does brings the question; what a rule or a schedule would do with it is refused until then'), r.notes.join('\n'));
  assert.ok(!r.notes.some((n) => n.includes('tellMe') && n.includes('nothing done in this look needed')), r.notes.join('\n'));
  // Allowed as the app opens, the same notification sent three times is one note with its count.
  const sent = await look({ definition: path }, { now: NOW, acts: [{ wait: 'P3D' }], allowOptional: 'at once' });
  assert.ok(sent.notes.includes('the app sent a notification titled "Daily reminder" (3 times)'), sent.notes.join('\n'));
  assert.ok(sent.notes.includes('a look keeps the 3 notifications in memory, and nobody received them'), sent.notes.join('\n'));
});

test('the same step asked of the person again is counted', async (t) => {
  const r = await look({ definition: writeApp(t, safetyApp()) }, { now: NOW, acts: [{ press: 'Choose' }, { press: 'Choose' }, { press: 'Choose' }] });
  assert.equal(r.ok, true, lookText(r));
  assert.ok(r.notes.includes('the app asked the person to choose files; a look answers every such step as cancelled (3 times)'), r.notes.join('\n'));
});
