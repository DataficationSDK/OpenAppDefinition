/**
 * A look says whose screen it shows, and `as` goes on as another of its
 * people: the same app, with what the others did to it, on that person's
 * screen, with the roles the reference host admits them with.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import type { LookAct } from '../src/look.ts';
import { CORE, NOW, here, safetyApp, writeApp } from './look-fixtures.ts';

const CHORES = join(here, 'look-apps', 'chores', 'app.oad.json');
const HOUSE = [
  { id: 'olu', name: 'Olu' },
  { id: 'ana', name: 'Ana', roles: [] },
];

test('chores: the text says who is looking; as a member the owner\'s button is absent and an owner-only action is refused', async () => {
  const acts: LookAct[] = [
    { press: 'Join the house' },
    { press: 'Add a chore' },
    { set: 'Chore', value: 'Take out the bins' },
    { set: 'Who does it', value: 'Olu' },
    { press: 'Add' },
    { as: 'ana' },
    { press: 'Join the house' },
    { press: 'Remove' },
    { as: 'olu' },
  ];
  const r = await look({ definition: CHORES }, { now: NOW, people: HOUSE, acts });
  assert.equal(r.ok, true, lookText(r));
  assert.deepEqual(r.person, { id: 'olu', name: 'Olu', owner: true, roles: ['organizer'], everyRole: true });
  assert.equal(lookText(r).split('\n')[2], 'looking as: olu "Olu", the owner, who holds every role: organizer');
  const owner = r.screens[5]!;
  assert.match(owner.text, /button \(button\) "Add a chore"/);
  const member = r.screens[6]!;
  assert.equal(member.after, 'as ana "Ana", a member with no roles');
  assert.deepEqual(member.problems, []);
  assert.doesNotMatch(member.text, /Add a chore|Give to someone else/, 'the owner\'s buttons are not on the member\'s screen');
  assert.match(member.text, /"Take out the bins"\n.*"Olu, due Nov 13, 2026" caption/, 'the chore the owner added is shared');
  assert.match(member.text, /button \(button\) "Join the house"/, 'the member has not joined: what they did is their own');
  assert.deepEqual(r.screens[8]!.problems, [
    'pressing "Remove" was refused: "Only the person who set up the chores can remove one."',
    'button (button) "Remove" shows an error in the app\'s words: "Only the person who set up the chores can remove one."',
  ]);
  const back = r.screens[9]!;
  assert.equal(back.after, 'as olu "Olu", the owner, who holds every role: organizer');
  assert.match(back.text, /item "ana":\n.*\n.*"Ana"/, 'the owner sees that the member joined');
  assert.match(back.text, /button \(button\) "Add a chore"/);
});

/** A list of things to buy, kept as `scope` says: for everyone, or for each person. */
function listApp(scope: 'shared' | 'user'): Record<string, unknown> {
  return {
    oad: '0.2',
    id: `com.example.look-list-${scope}`,
    version: '1.0.0',
    meta: { name: 'Groceries', description: 'Things to buy.' },
    uses: { catalogs: { core: CORE } },
    state: {
      items: { type: { type: 'array', items: { type: 'string' } }, initial: [], ...(scope === 'shared' ? { scope: 'shared' } : {}), description: 'Things to buy.' },
    },
    actions: { add: { description: 'Adds a thing.', input: { what: { type: 'string', description: 'What.' } }, steps: [{ append: 'state.items', value: '=input.what' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Groceries',
            state: { what: { type: 'string?', description: 'Being typed.' } },
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:list', props: { label: 'To buy', items: '=state.items', itemKey: '', empty: 'Nothing to buy.' }, slots: { item: { control: 'core:text', props: { value: '=item' } } } },
                { control: 'core:textInput', props: { label: 'Thing' }, bind: { value: 'view.what' } },
                { control: 'core:button', props: { label: 'Add' }, on: { press: { run: 'add', with: { what: '=default(view.what, "")' } } } },
              ],
            },
          },
        },
      },
    },
  };
}

test('one person adds to a list and the other looks: a shared list holds it, a list of each person\'s own does not', async (t) => {
  const acts: LookAct[] = [{ set: 'Thing', value: 'Milk' }, { press: 'Add' }, { as: 'ana' }];
  const shared = await look({ definition: writeApp(t, listApp('shared')) }, { now: NOW, people: HOUSE, acts });
  const own = await look({ definition: writeApp(t, listApp('user')) }, { now: NOW, people: HOUSE, acts });
  assert.match(shared.screens[2]!.text, /list \(list\) "To buy" 1 item\(s\)/);
  assert.match(own.screens[2]!.text, /list \(list\) "To buy" 1 item\(s\)/, 'the owner sees what they added');
  assert.match(shared.screens[3]!.text, /list \(list\) "To buy" 1 item\(s\)[\s\S]*"Milk"/, 'shared: the other person finds it');
  assert.match(own.screens[3]!.text, /list \(list\) "To buy" 0 item\(s\) empty "Nothing to buy\."/, 'not shared: the other person finds nothing');
  // The same look gives the same text.
  const again = await look({ definition: writeApp(t, listApp('shared')) }, { now: NOW, people: HOUSE, acts });
  assert.equal(lookText(again), lookText(shared));
});

test('as with no people says how to give them; a person not among them, or of the wrong kind, is a problem line', async (t) => {
  const path = writeApp(t, listApp('shared'));
  const alone = await look({ definition: path }, { now: NOW, acts: [{ as: 'ana' }] });
  assert.equal(alone.person?.id, 'local-user');
  assert.equal(
    alone.screens[1]!.problems[0],
    'this look has one person, its owner local-user "You", so there is nobody else to look as; to look as someone else, give the look its people, the owner first: people: [{ id, name, roles }], such as people: [{ "id": "olu", "name": "Olu" }, { "id": "ana", "name": "Ana", "roles": [] }]',
  );
  // Each ends the walk, so each is the first act of its own look, before an as that would work.
  const screens = [];
  for (const act of [{ as: 'bob' }, { as: 7 }, { as: 'ana', also: 1 }]) {
    const r = await look({ definition: path }, { now: NOW, people: HOUSE, acts: [act, { as: 'ana' }] as never });
    assert.equal(r.screens.length, 2);
    assert.equal(r.screens[1]!.problems[1], 'the 1 act after this one was not tried; correct this act and run again');
    screens.push(r.screens[1]!);
  }
  const p = [undefined, ...screens.map((s) => s.problems[0])];
  assert.equal(p[1], '"bob" is not one of the people of this look, who are: olu, ana; the act was skipped');
  assert.match(p[2]!, /^as must be the id of one of the look's people, at most 500 characters/);
  // An as longer than 500 characters is refused before the look starts (see look-copy.test.ts).
  assert.match(p[3]!, /^it is not one of /);
  assert.ok(screens.every((s) => !s.after.startsWith('as ana')), 'nobody else was looked as');
});

test('a look opens the screens of at most 4 people; the option as starts on a member\'s screen', async (t) => {
  const path = writeApp(t, listApp('shared'));
  const people = ['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => ({ id, name: id.toUpperCase() }));
  const r = await look({ definition: path }, { now: NOW, people, as: 'p2', acts: [{ as: 'p1' }, { as: 'p3' }, { as: 'p4' }, { as: 'p2' }, { as: 'p5' }] });
  assert.deepEqual(r.person, { id: 'p2', name: 'P2', owner: false, roles: [], everyRole: false });
  assert.match(lookText(r), /^app .*\nchecks: passed, no warnings\nlooking as: p2 "P2", a member with no roles\nclock: 2026-11-13T12:00:00Z, time zone UTC, moved only by a wait act\n/);
  assert.deepEqual(r.screens.slice(1, 4).map((s) => s.problems), [[], [], []]);
  assert.deepEqual(r.screens[4]!.problems, [], 'a person already open is looked as again');
  assert.equal(r.screens[5]!.problems[0], 'a look opens the screens of at most 4 people, and these are open: p2, p1, p3, p4; the act was skipped');
});

test('shared among several people, the instance\'s optional requests are answered as the app opens, as the reference host asks the owner', async (t) => {
  const path = writeApp(t, safetyApp());
  const alone = await look({ definition: path }, { now: NOW });
  const two = await look({ definition: path }, { now: NOW, people: HOUSE });
  const answer = (r: typeof alone, key: string): string | undefined => r.asked.find((a) => a.key === key)?.answer;
  assert.equal(answer(alone, 'tellMe'), 'not asked');
  assert.equal(answer(two, 'tellMe'), 'allowed');
});

test('people the reference host would refuse are refused before the app opens, in the host\'s words', async () => {
  const cases: [{ id: string; name: string; roles?: string[] }[], string][] = [
    [[{ id: 'olu', name: 'Olu' }, { id: 'ana', name: 'Ana', roles: ['organiser'] }], 'Ana is given the role organiser, which this app does not declare. It declares: organizer.'],
    [[{ id: 'olu', name: 'Olu', roles: ['boss'] }, { id: 'ana', name: 'Ana', roles: [] }], 'The role boss, given to the owner, Olu, is not one this app declares. It declares: organizer.'],
    [
      [{ id: 'olu', name: 'Olu', roles: [] }, { id: 'ana', name: 'Ana', roles: ['organizer'] }],
      "Ana is given the role organizer, which the owner, Olu, does not hold: a member's roles come from the owner's. Leave the owner's roles out so that the owner holds every role, or give the owner organizer too.",
    ],
  ];
  for (const [people, words] of cases) {
    const r = await look({ definition: CHORES }, { now: NOW, people });
    assert.equal(r.ok, false, lookText(r));
    assert.equal(r.failure, words);
    assert.equal(r.person, undefined, 'nobody is described as holding a role');
    assert.deepEqual(r.screens, []);
  }
  // People the host admits open as before.
  const ok = await look({ definition: CHORES }, { now: NOW, people: [{ id: 'olu', name: 'Olu' }, { id: 'ana', name: 'Ana', roles: ['organizer'] }], as: 'ana' });
  assert.equal(ok.ok, true, lookText(ok));
  assert.match(lookText(ok), /^looking as: ana "Ana", a member with the roles organizer$/m);
});
