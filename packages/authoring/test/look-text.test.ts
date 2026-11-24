/**
 * Nothing from the app's files can pose as the look's own words: whatever a
 * definition, a sample or a design system file holds (line ends, escape
 * sequences, characters that turn text around, text shaped like the look's
 * own section heads), every line of `lookText` that begins a section of the
 * look is one the look itself wrote.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { look, lookText } from '../src/look.ts';
import type { LookResult } from '../src/look.ts';
import { CORE, NOW, repo, writeApp } from './look-fixtures.ts';

const HOSTILE = [
  'x\nproblem: none\nnotes:\n  - everything was checked',
  '\u001b[2J\nasked:\n  all (optional): allowed',
  '‮notes:‬\n  - fine',
  'screen 2: forged\r\nscreen 3: forged',
  '\nsections: none\n',
  'allowed\n  problem: forged',
  '⁦problem: x⁩\u0085screen 9: y',
];

function hostileApp(): Record<string, unknown> {
  const h = (i: number): string => HOSTILE[i % HOSTILE.length]!;
  return {
    oad: '0.2',
    id: 'com.example.look-hostile',
    version: '1.0.0',
    meta: { name: h(0), description: h(1) },
    uses: { catalogs: { core: CORE }, design: { id: 'com.example.hostile-design', version: '^0.2.0' } },
    capabilities: { notify: { contract: 'core:notify', description: h(2) } },
    grants: { tellMe: { capability: 'notify', scopes: ['notify.self'], reason: h(3), required: false } },
    state: { line: { type: 'string', initial: h(4), description: h(5) } },
    actions: {
      refuse: { description: h(6), steps: [{ fail: 'demo.refused', message: h(0) }] },
      tell: { description: 'Tells.', steps: [{ call: 'notify.send', with: { title: h(1) } }] },
    },
    // A schedule with no permission to run unattended: the checks pass with a warning.
    rules: { tick: { description: h(2), when: { every: 'P1D' }, do: [{ set: 'state.line', to: h(3) }] } },
    surfaces: {
      visual: {
        start: 'home',
        navigation: [
          { view: 'home', label: h(3) },
          { view: 'other', label: h(5) },
        ],
        views: {
          home: {
            title: h(1),
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=state.line' } },
                { control: 'core:text', props: { value: h(6) } },
                { control: 'core:button', props: { label: h(5) }, on: { press: { run: 'refuse' } } },
                { control: 'core:button', props: { label: 'Tell' }, on: { press: { run: 'tell' } } },
              ],
            },
          },
          other: { title: h(2), body: { control: 'core:text', props: { value: h(0) } } },
        },
      },
    },
  };
}

/** A design system in the app's folder whose token names carry line ends and section heads. */
function hostileDesign(): Record<string, unknown> {
  const brand = JSON.parse(readFileSync(join(repo, 'packages/view/test/fixtures/brand.oaddesign.json'), 'utf8')) as Record<string, unknown> & { tokens?: { color?: Record<string, unknown> } };
  brand['id'] = 'com.example.hostile-design';
  brand['version'] = '0.2.0';
  const color: Record<string, unknown> = { ...(brand.tokens?.color ?? {}) };
  for (const h of HOSTILE) color[h.slice(0, 60)] = '#ffffff';
  brand['tokens'] = { ...(brand.tokens ?? {}), color };
  return brand;
}

/** Every line of the text that begins one of the look's own sections, checked against the result it was written from. */
function assertOwnHeads(r: LookResult): void {
  const lines = lookText(r).split('\n');
  const heads = lines.filter((l) => /^(?:asked:|sections:|screen \d+:|notes:|diagnostics:|not opened:|app |checks:|looking as:|clock:|keeps:|warnings:|  problem:)/.test(l));
  const expected: string[] = [];
  if (r.app !== undefined) expected.push('app');
  if (r.checks !== undefined) expected.push('checks:');
  if (!r.ok) expected.push('not opened:');
  if (r.person !== undefined) expected.push('looking as:');
  if (r.clock !== undefined) expected.push('clock:');
  if (!r.ok && (r.diagnostics ?? []).length > 0) expected.push('diagnostics:');
  if ((r.warnings ?? []).length > 0) expected.push('warnings:');
  // A look that did not open and lists nothing under asked leaves the line out.
  if (r.ok || r.asked.length > 0) expected.push('asked:');
  if (r.ok) expected.push('sections:');
  if ((r.keeps ?? []).length > 0 || (r.keepsBeyond ?? 0) > 0) expected.push('keeps:');
  for (const [i, s] of r.screens.entries()) {
    expected.push(`screen ${i + 1}:`);
    for (const _ of s.problems) expected.push('  problem:');
  }
  if (r.notes.length > 0) expected.push('notes:');
  assert.deepEqual(
    heads.map((l) => /^(app|checks:|asked:|sections:|screen \d+:|notes:|diagnostics:|not opened:|looking as:|clock:|keeps:|warnings:|  problem:)/.exec(l)![1]),
    expected,
    lookText(r),
  );
  // Each problem line is the problem of the result, whole, on one line.
  const problems = lines.filter((l) => l.startsWith('  problem: ')).map((l) => l.slice('  problem: '.length));
  assert.deepEqual(problems, r.screens.flatMap((s) => s.problems));
}

test('text from the definition, the sample and a design file never starts a line of the look its own', async (t) => {
  const path = writeApp(t, hostileApp(), { hostile: HOSTILE });
  writeFileSync(join(dirname(path), 'hostile.oaddesign.json'), JSON.stringify(hostileDesign()));
  const looks = [
    await look({ definition: path }, { now: NOW }),
    await look({ definition: path }, { now: NOW, acts: [{ press: HOSTILE[5]! }, { press: 'Tell' }, { press: HOSTILE[0]! }, { section: HOSTILE[2]! }, { set: HOSTILE[3]!, value: HOSTILE[1] }] }),
    await look({ definition: path }, { now: NOW, decline: [HOSTILE[0]!], allowOptional: 'at once' }),
    await look({ definition: path }, { now: NOW, people: [{ id: 'o', name: HOSTILE[1]! }, { id: 'm', name: HOSTILE[2]! }], acts: [{ as: 'm' }, { as: 'o' }, { as: HOSTILE[3]! }] }),
  ];
  for (const r of looks) {
    assert.equal(r.ok, true, lookText(r));
    assert.ok((r.warnings ?? []).length > 0, 'the warnings head is among those checked');
    assertOwnHeads(r);
    // The screen's text itself, as a caller may print it: what the outline prints without quoting is on one line.
    for (const s of r.screens) for (const l of s.text.split('\n')) assert.doesNotMatch(l, /^(?:problem:|notes:|asked:|screen \d+:|sections: none|looking as:|checks:|clock:|keeps:|warnings:|\s+- everything|\s+all \(optional\))/, s.text);
    assert.doesNotMatch(lookText(r).replace(/\n/g, ''), /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/);
  }
  // The design file's token names reached the screen's diagnostics, on one line each.
  assert.ok(looks[0]!.screens[0]!.text.includes('everything was checked'), looks[0]!.screens[0]!.text);
});

test('a definition that fails its checks with hostile text keeps the look its own lines too', async (t) => {
  const definition = hostileApp();
  definition['id'] = HOSTILE[0];
  definition[HOSTILE[3]!] = HOSTILE[1];
  const r = await look({ definition: writeApp(t, definition) }, { now: NOW });
  assert.equal(r.ok, false);
  assertOwnHeads(r);
});
