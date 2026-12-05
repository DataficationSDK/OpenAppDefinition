/**
 * Everything a look returns is inside one budget: `lookText` is never longer
 * than `maxChars`, the diagnostics, what was asked, the problem lines and the
 * notes count against it, and the result itself is bounded and cleaned in
 * every string, since a caller may print its fields.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ACTS_CEILING, look, lookText } from '../src/look.ts';
import type { LookResult } from '../src/look.ts';
import { fitResult } from '../src/look-fit.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** A definition that fails its checks `n` times over, and once with a very long message. */
function failingApp(n: number): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (let i = 0; i < n; i++) state[`s${i}`] = { type: 'nosuchtype', description: 'd' };
  return { oad: '0.2', id: 'com.example.look-failing', version: '1.0.0', meta: { name: 'Failing', description: 'Fails.' }, uses: { catalogs: { core: CORE } }, state, [`x${'y'.repeat(3000)}`]: 1 };
}

/** An app that opens and asks for seventy things with long reasons, draws forty-five errors, and has acts that cannot be done. */
function wordyApp(): Record<string, unknown> {
  const grants: Record<string, unknown> = {};
  const code: Record<string, unknown> = {};
  for (let i = 0; i < 70; i++) {
    code[`m${i}`] = { description: 'A module.', runtime: 'js', input: {}, output: 'integer', source: 'export default function () { return 1; }' };
    grants[`g${i}`] = { code: `m${i}`, reason: 'Reason words. '.repeat(60) };
  }
  const children = Array.from({ length: 45 }, (_, i) => ({ control: 'core:text', id: `bad${i}`, props: { value: '=state.items[3]' } }));
  return {
    oad: '0.2',
    id: 'com.example.look-wordy',
    version: '1.0.0',
    meta: { name: 'Wordy', description: 'Says a lot.' },
    uses: { catalogs: { core: CORE } },
    grants,
    code,
    state: { items: { type: { type: 'array', items: { type: 'string' } }, initial: [], description: 'Nothing.' } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:stack', children } } } } },
  };
}

const acts = Array.from({ length: 40 }, (_, i) => ({ press: `${'n'.repeat(300)}${i}` }));

/** Every string anywhere in a value. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v !== null && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
}

function assertBounded(r: LookResult, maxChars: number): void {
  assert.ok(lookText(r).length <= maxChars, `lookText is ${lookText(r).length} characters, more than ${maxChars}`);
  assert.ok((r.diagnostics ?? []).length <= 50);
  for (const d of (r.diagnostics ?? []) as { message: string }[]) assert.ok(d.message.length <= 500);
  for (const a of r.asked) assert.ok(a.text.length <= 600);
  assert.ok(r.asked.reduce((n, a) => n + a.text.length + a.key.length, 0) <= maxChars / 3);
  // Only a screen's text and a request's words keep line ends; nothing anywhere keeps another control character.
  for (const s of strings(r)) assert.doesNotMatch(s, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
}

test('a definition that fails its checks many times over gives at most 50 diagnostics, each cut, inside maxChars', async (t) => {
  const path = writeApp(t, failingApp(600));
  for (const maxChars of [2000, 5000, 60_000]) {
    const r = await look({ definition: path }, { now: NOW, maxChars });
    assert.equal(r.ok, false);
    assertBounded(r, maxChars);
    assert.ok(r.notes.some((n) => /^the checks gave \d+ diagnostics; the first 50 are listed and \d+ more are not$/.test(n)), r.notes.join('\n'));
    if (maxChars !== 2000) {
      assert.equal(r.diagnostics!.length, 50);
    } else assert.ok(r.notes.some((n) => n.startsWith(`to keep the look within maxChars (${maxChars} characters in all), these were left out: `)), r.notes.join('\n'));
  }
  const one = await look({ definition: writeApp(t, failingApp(0)) }, { now: NOW });
  const long = (one.diagnostics as { message: string }[]).find((d) => d.message.endsWith(' [cut]'));
  assert.ok(long !== undefined && long.message.length === 500, 'the long message is cut at 500 characters and marked');
});

test('what was asked, the problem lines and the notes of an app that opens count against maxChars', async (t) => {
  const path = writeApp(t, wordyApp());
  for (const maxChars of [2000, 7000, 60_000]) {
    const r = await look({ definition: path }, { now: NOW, maxChars, acts, allowOptional: 'at once' });
    assert.equal(r.ok, true, r.failure);
    assertBounded(r, maxChars);
    assert.ok(r.asked.length < 70, 'not every request fits in a third of the budget');
    assert.ok(r.notes.some((n) => /^\d+ more requests of the app are not listed under asked/.test(n)), r.notes.join('\n'));
  }
  const all = await look({ definition: path }, { now: NOW, maxChars: 1_000_000, acts, allowOptional: 'at once' });
  assertBounded(all, 1_000_000);
  // Each request's words are cut to 600 characters by whole lines, the line that reaches the bound built again shorter: its text is cut before it is quoted.
  for (const a of all.asked) {
    assert.ok(a.text.length <= 600, a.text);
    assert.match(a.text, /\.\.\."$|\(\d+ more lines? of what the host says of this request (is|are) left out\)$/, a.text);
    for (const l of a.text.split('\n')) assert.doesNotMatch(l, /\[cut\]/, l);
  }
});

test('a result built elsewhere is fitted to maxChars, whatever its fields hold', () => {
  const screen = { after: 'opened\nscreen 9: forged', text: 'x\n'.repeat(5000), problems: Array.from({ length: 100 }, () => 'p'.repeat(2000)) };
  const r: LookResult = {
    ok: true,
    app: { id: 'a\u001b[2J', name: 'n'.repeat(1000), version: '1' },
    asked: Array.from({ length: 200 }, (_, i) => ({ key: `k${i}`, required: false, text: 'w'.repeat(5000), answer: 'allowed' as const })),
    sections: Array.from({ length: 3000 }, (_, i) => ({ id: `s${i}`, label: 'l'.repeat(100) })),
    screens: Array.from({ length: 50 }, () => screen),
    notes: Array.from({ length: 500 }, (_, i) => `note ${i} ${'z'.repeat(1000)}`),
  };
  for (const maxChars of [2000, 2001, 3333, 10_000, 99_999, 1_000_000]) {
    const fitted = fitResult(r, maxChars);
    assertBounded(fitted, maxChars);
    assert.ok(!lookText(fitted).includes('\nscreen 9: forged'));
  }
});

/** Characters of the longest names, keys, labels and messages below: far more than any line of the look keeps. */
const LONG = 3000;

/**
 * An app whose every name, role, label, key and message is long (the checks
 * set no bound on them below the size of the file), with something under
 * every head of the text: a warning, requests, sections, entries it keeps, a
 * notification, a refusal in the app's words.
 */
function longestApp(): Record<string, unknown> {
  const roles: Record<string, unknown> = {};
  for (let i = 0; i < 30; i++) roles[`r${i}${'x'.repeat(LONG)}`] = { description: 'd'.repeat(LONG) };
  // Roles a person of the look can be given: at most 64 characters each.
  for (let i = 0; i < 64; i++) roles[`m${String(i).padStart(2, '0')}${'y'.repeat(61)}`] = { description: 'A role.' };
  const state: Record<string, unknown> = { line: { type: 'string', initial: 'v'.repeat(LONG), description: 'w'.repeat(LONG) } };
  for (let i = 0; i < 40; i++) state[`k${i}${'z'.repeat(LONG)}`] = { type: 'string', initial: 'v', scope: i % 2 === 0 ? 'shared' : 'user', description: 'An entry.' };
  const label = (c: string): string => c.repeat(LONG);
  return {
    oad: '0.2',
    // The longest id the host installs: 256 characters.
    id: `com.example.${'a'.repeat(256 - 'com.example.'.length)}`,
    version: `1.0.0-${'b'.repeat(LONG)}`,
    meta: { name: 'N'.repeat(LONG), description: 'Long in every name.' },
    uses: { catalogs: { core: CORE } },
    roles,
    capabilities: { notify: { contract: 'core:notify', description: 'n'.repeat(LONG) } },
    grants: { [`tellMe${'t'.repeat(LONG)}`]: { capability: 'notify', scopes: ['notify.self'], reason: 'r'.repeat(LONG), required: false } },
    state,
    actions: {
      tell: { description: 'Tells.', steps: [{ call: 'notify.send', with: { title: 'T'.repeat(200), body: 'B'.repeat(LONG) } }] },
      refuse: { description: 'Refuses.', steps: [{ fail: 'demo.refused', message: 'M'.repeat(LONG) }] },
    },
    // A schedule with no permission to run unattended: the checks pass with a warning.
    rules: { [`daily${'q'.repeat(LONG)}`]: { description: 'Each day.', when: { every: 'P1D' }, do: [{ set: 'state.line', to: 'daily' }] } },
    surfaces: {
      visual: {
        start: 'home',
        navigation: [
          { view: 'home', label: label('H') },
          { view: 'other', label: label('O') },
        ],
        views: {
          home: {
            title: label('V'),
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=state.line' } },
                { control: 'core:button', props: { label: 'Tell' }, on: { press: { run: 'tell' } } },
                { control: 'core:button', props: { label: 'Refuse' }, on: { press: { run: 'refuse' } } },
                { control: 'core:button', props: { label: label('L') }, on: { press: { run: 'tell' } } },
              ],
            },
          },
          other: { title: label('W'), body: { control: 'core:text', props: { value: label('X') } } },
        },
      },
    },
  };
}

/** The look's people at the longest the host takes them: ids of 64 characters, names of 200, a member with 64 roles the app declares. */
function longestPeople(definition: Record<string, unknown>): { id: string; name: string; roles?: string[] }[] {
  const given = Object.keys(definition['roles'] as Record<string, unknown>).filter((r) => r.length <= 64);
  return [
    { id: 'o'.repeat(64), name: 'O'.repeat(200) },
    { id: 'm'.repeat(64), name: 'P'.repeat(200), roles: given },
  ];
}

/** Every line of the text, each with the head that says what kind it is. */
function assertHeadsBounded(r: LookResult): void {
  const lines = lookText(r).split('\n');
  const app = lines.find((l) => l.startsWith('app '));
  assert.ok(app !== undefined && app.length <= 300, `the app line is ${app?.length} characters`);
  if (r.person !== undefined) {
    const person = lines.find((l) => l.startsWith('looking as: '));
    assert.ok(person !== undefined && person.length <= 450, `the person line is ${person?.length} characters`);
    assert.ok(r.person.roles.length <= 5 && r.person.roles.every((x) => x.length <= 40), JSON.stringify(r.person.roles));
    assert.ok(r.person.id.length <= 64 && r.person.name.length <= 80);
  }
  assert.ok(r.app!.id.length <= 120 && r.app!.name.length <= 120 && r.app!.version.length <= 40, JSON.stringify(r.app));
  const checks = lines.find((l) => l.startsWith('checks: '));
  assert.ok(checks !== undefined && checks.length <= 40, `the checks line is ${checks}`);
  if (r.clock !== undefined) {
    const clock = lines.find((l) => l.startsWith('clock: '));
    assert.ok(clock !== undefined && clock.length <= 120, `the clock line is ${clock?.length} characters`);
  }
}

test('a definition long in every name, role, label, key and message keeps every line of the look within maxChars, at the smallest budget too', async (t) => {
  const definition = longestApp();
  const path = writeApp(t, definition);
  const acts = [{ press: 'Tell' }, { press: 'Refuse' }, { wait: 'P2D' }];
  // A section that is not there ends the walk, so it comes last.
  const missing = { section: 'O'.repeat(500) };
  const people = longestPeople(definition);
  const without = await look({ definition: path }, { now: NOW, maxChars: 2000, acts: [...acts, missing] });
  const withPeople = await look({ definition: path }, { now: NOW, maxChars: 2000, people, acts: [...acts, { as: people[1]!.id }, missing] });
  for (const r of [without, withPeople]) {
    assert.equal(r.ok, true, lookText(r));
    assertBounded(r, 2000);
    assertHeadsBounded(r);
    // An id the look cut carries the look's mark, so it is quoted.
    assert.ok(lookText(r).startsWith('app "com.example.aaa'), lookText(r));
  }
  // The owner who holds every role: five are named, in the order the host's directory gives them, the rest counted, in the result and in the text.
  assert.equal(without.person!.roles.length, 5);
  assert.equal(without.person!.rolesBeyond, 89);
  assert.match(lookText(without), /^looking as: local-user "You", the owner, who holds every role: "m00y+ \[cut\]", "m01y+ \[cut\]", "m02y+ \[cut\]", "m03y+ \[cut\]", "m04y+ \[cut\]" and 89 more$/m);
  // A request too long for its share is listed without its words, never left for "asked: nothing" to deny.
  assert.equal(without.asked.length, 1);
  // Sections that do not fit are counted, never denied.
  assert.doesNotMatch(lookText(without), /^sections: none$/m);
  assert.doesNotMatch(lookText(without), /^asked: nothing$/m);
  assert.match(lookText(withPeople), /^looking as: o{64} "O+ \[cut\]", the owner, who holds every role: /m);
  // With room enough, every head of the text has something under it.
  const all = await look({ definition: path }, { now: NOW, maxChars: 1_000_000, people, acts: [...acts, { as: people[1]!.id }, missing] });
  assert.equal(all.ok, true);
  for (const head of ['warnings:', 'asked:', 'sections: ', 'keeps:', 'notes:']) assert.ok(lookText(all).split('\n').some((l) => l.startsWith(head)), `${head} in ${lookText(all).slice(0, 3000)}`);
  assert.ok(all.screens.some((s) => s.problems.some((p) => p.includes('MMMMMMMMMM'))), 'the refusal in the app\'s words is a problem line');
  assert.ok(all.notes.some((n) => n.includes('TTTTTTTTTT')), all.notes.join('\n'));
  // The line of the act is built again shorter: the name and the roles are cut before they are quoted.
  assert.match(all.screens.at(-2)!.after, /^as m{64} "P+\.\.\.", a member with the roles "m00y+(?: \[cut\]|\.\.\.)", "m01y+(?: \[cut\]|\.\.\.)", /);
  for (const maxChars of [2000, 2001, 2300, 3000, 4500, 7000, 12_000, 60_000, 1_000_000]) {
    const fitted = fitResult(all, maxChars);
    assertBounded(fitted, maxChars);
    assertHeadsBounded(fitted);
  }
});

test('the budget at its smallest holds with show "all" and with show "last"', async (t) => {
  const definition = longestApp();
  const path = writeApp(t, definition);
  const people = longestPeople(definition);
  // The walk would end at the section that is not there, with one act not tried.
  const acts = [{ press: 'Tell' }, { press: 'Refuse' }, { press: 'Tell' }, { wait: 'P2D' }, { as: people[1]!.id }, { section: 'O'.repeat(500) }, { press: 'Tell' }];
  for (const show of ['all', 'last'] as const) {
    const r = await look({ definition: path }, { now: NOW, maxChars: 2000, people, acts, show });
    assert.equal(r.ok, true, lookText(r));
    assertBounded(r, 2000);
    assertHeadsBounded(r);
  }
  const full = await look({ definition: path }, { now: NOW, maxChars: 1_000_000, people, acts, show: 'last' });
  assert.equal(full.actsNotTried, 1);
  assert.equal(full.screens.length, 7);
  for (const maxChars of [2000, 2001, 2300, 3000, 4500, 7000, 12_000, 60_000, 1_000_000]) {
    for (const show of ['all', 'last'] as const) {
      const fitted = fitResult(full, maxChars, show);
      assertBounded(fitted, maxChars);
      assertHeadsBounded(fitted);
      // At every budget the act the walk ended at, why, and how many acts were not tried are in the text.
      const text = lookText(fitted);
      assert.match(text, /\nscreen 7: section "O+[^\n]*\n/, `${show} at ${maxChars}`);
      assert.match(text, /\n {2}problem: no section is called "O+/, `${show} at ${maxChars}: ${text}`);
      assert.match(text, /\n {2}problem: the 1 act after this one was not tried; correct this act and run again\n/, `${show} at ${maxChars}`);
    }
  }
});

test('every head line at its largest together fits the smallest budget', () => {
  const r: LookResult = {
    ok: false,
    app: { id: 'a'.repeat(5000), name: 'n'.repeat(5000), version: 'v'.repeat(5000) },
    checks: { warnings: Number.MAX_SAFE_INTEGER },
    failure: 'f'.repeat(5000),
    person: { id: 'p'.repeat(5000), name: 'q'.repeat(5000), owner: true, roles: Array.from({ length: 100 }, () => 'r'.repeat(5000)), everyRole: false, rolesBeyond: Number.MAX_SAFE_INTEGER },
    clock: 'c'.repeat(5000),
    actsNotTried: Number.MAX_SAFE_INTEGER,
    asked: [],
    sections: [],
    screens: [],
    notes: [],
  };
  const fitted = fitResult(r, 2000);
  const text = lookText(fitted);
  assert.ok(text.length <= 2000, `${text.length}`);
  const heads = text.split('\n').filter((l) => /^(?:app |checks: |not opened: |looking as: |clock: )/.test(l));
  assert.equal(heads.length, 5, text);
  assert.equal(heads[1], `checks: passed, ${Number.MAX_SAFE_INTEGER} warnings`);
  assert.ok(heads.reduce((n, l) => n + l.length + 1, 0) <= 2000 - 'asked: nothing\n'.length, text);
  assert.ok(fitted.clock!.length <= 64 && fitted.actsNotTried! <= MAX_ACTS_CEILING, JSON.stringify(fitted));
  // A count that is not one is left out.
  assert.deepEqual(fitResult({ ...r, checks: { warnings: -1 }, actsNotTried: 1.5 }, 2000).checks, { warnings: 0 });
  assert.equal(fitResult({ ...r, actsNotTried: 1.5 }, 2000).actsNotTried, undefined);
});
