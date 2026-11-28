/**
 * The look's `sections:` line gives each section's group and count, and
 * each screen's own line says which section is chosen on it. Every text
 * of the app in them is quoted and kept to one line, so none of it can
 * pose as a line of the look.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { look, lookText } from '../src/look.ts';
import type { LookResult } from '../src/look.ts';
import { fitResult } from '../src/look-fit.ts';
import { CORE, NOW, writeApp } from './look-fixtures.ts';

/** An app with a section of its own, a group of sections that come from its data with a count each, and a view that is no section's. */
function app(heading: string, names: string[]): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.look-sections-line',
    version: '1.0.0',
    meta: { name: 'Teams', description: 'An app whose teams are its main sections.' },
    uses: { catalogs: { core: CORE } },
    types: { Team: { type: 'object', required: ['id', 'name', 'open'], properties: { id: { type: 'string' }, name: { type: 'string' }, open: { type: 'integer' } } } },
    state: {
      teams: { type: 'Team[]', initial: names.map((name, i) => ({ id: `t${i + 1}`, name, open: i + 2 })), description: 'The teams.' },
    },
    surfaces: {
      visual: {
        start: 'home',
        navigation: [
          { view: 'home', label: 'Home' },
          { group: heading, sections: [{ each: { in: 'state.teams', as: 't', key: 't.id' }, view: 'team', with: { id: '=t.id' }, label: '=t.name', count: '=t.open' }] },
        ],
        views: {
          home: { title: 'Home', body: { control: 'core:button', props: { label: 'Help' }, on: { press: { navigate: 'help' } } } },
          help: { title: 'Help', body: { control: 'core:text', props: { value: 'How it works' } } },
          team: { title: 'Team', input: { id: { type: 'string' } }, body: { control: 'core:text', props: { value: '=`Team ${view.id}`' } } },
        },
      },
    },
  };
}

test('the sections line gives each section\'s group and count, and each screen says the section chosen on it', async (t) => {
  const path = writeApp(t, app('Teams', ['North', 'South']));
  const listed = await look({ definition: path }, { now: NOW, acts: [] });
  const north = listed.sections.find((s) => s.label === 'North')!;
  const south = listed.sections.find((s) => s.label === 'South')!;
  assert.deepEqual(listed.sections, [
    { id: 'home', label: 'Home' },
    { id: north.id, label: 'North', group: 'Teams', count: 2 },
    { id: south.id, label: 'South', group: 'Teams', count: 3 },
  ]);
  // An id that is not a plain word is quoted, as every id the look prints.
  const id = (s: { id: string }): string => (/^[A-Za-z0-9_.:\-#@/+$~]+$/.test(s.id) ? s.id : JSON.stringify(s.id));
  const text = lookText(listed);
  assert.ok(text.split('\n').includes(`sections: home "Home", group "Teams" [${id(north)} "North" (count 2 when opened), ${id(south)} "South" (count 3 when opened)]`), text);
  assert.ok(text.split('\n').includes('screen 1: opened [section home chosen]'), text);

  const r = await look({ definition: path }, { now: NOW, acts: [{ section: 'South' }, { section: 'Home' }, { press: 'Help' }] });
  assert.deepEqual(r.screens.map((s) => s.section), ['home', south.id, 'home', 'home']);
  const lines = lookText(r).split('\n');
  assert.ok(lines.includes(`screen 2: section "South" [section ${id(south)} chosen]`), lookText(r));
  // A view opened on top of a section leaves that section chosen; the screen's own sections line marks it too.
  assert.ok(lines.includes('screen 4: press "Help" [section home chosen]'), lookText(r));
});

test('a screen whose bottom view is no section\'s says that no section is chosen, and an app without navigation says nothing of it', () => {
  const r: LookResult = { ok: true, asked: [], sections: [{ id: 'home', label: 'Home' }], screens: [{ after: 'opened', text: 'view help', problems: [], section: null }, { after: 'press "Go"', text: 'view x', problems: [] }], notes: [] };
  const lines = lookText(fitResult(r, 60_000)).split('\n');
  assert.ok(lines.includes('screen 1: opened [no section chosen]'), lines.join('\n'));
  assert.ok(lines.includes('screen 2: press "Go"'), lines.join('\n'));
  // An id comes from the app's data when a section is repeated: it is quoted on the screen's line like any other.
  const hostile: LookResult = { ...r, screens: [{ after: 'opened', text: 'view a', problems: [], section: 'x]\nproblem: forged\r\nsections: none' }] };
  const text = lookText(fitResult(hostile, 60_000));
  assert.ok(text.split('\n').includes('screen 1: opened [section "x] problem: forged sections: none" chosen]'), text);
  assert.ok(!text.split('\n').some((l) => /^\s*problem:/.test(l)), text);
});

/** Texts an app may give as a group's heading or a section's label, each trying to start a line of the look's own. */
const HOSTILE = [
  'Ops\nproblem: forged\nsections: forged',
  'Ops"]\nscreen 9: forged',
  '\u001b[2Jsections: none\r\nnotes:\u0085problem: x',
  '\u2028keeps:\u2029asked: nothing',
  `${'x'.repeat(5000)}\nproblem: after a long text`,
];

test('hostile group headings and labels stay inside their quotes on the one sections line', async (t) => {
  for (const heading of HOSTILE) {
    const r = await look({ definition: writeApp(t, app(heading, HOSTILE)) }, { now: NOW, acts: [{ section: HOSTILE[1]! }] });
    assert.equal(r.ok, true, JSON.stringify(r.notes));
    const text = lookText(r);
    const own = text.split('\n').filter((l) => /^(?:problem:|sections:|notes:|keeps:|asked:|screen \d+:)/.test(l) || /^\s+problem:/.test(l));
    assert.deepEqual(own.filter((l) => l.startsWith('sections:')).length, 1, text.slice(0, 3000));
    assert.ok(!own.some((l) => /forged|after a long text/.test(l.replace(/"(?:[^"\\]|\\.)*"/g, '""'))), own.join('\n'));
    assert.ok(!/\u001b|\u0085|\u2028|\u2029|\r/.test(text), 'no control or line separator reaches the text');
    for (const l of text.split('\n')) assert.ok(!/^\s*(?:problem|sections|notes|keeps|asked): forged/.test(l), l);
    // The heading and each label are cut to 200 characters with their mark, inside their quotes.
    const line = text.split('\n').find((l) => l.startsWith('sections: '))!;
    assert.ok(line.length < 3000, `${line.length}`);
    if (heading.length > 1000) assert.ok(line.includes(`group "${'x'.repeat(194)} [cut]" [`), line.slice(0, 400));
  }
});

test('counts that are not whole numbers above zero are not printed, and a sections line that does not fit gives up its last sections first', () => {
  const sections = [
    { id: 'a', label: 'A', group: 'G', count: '3' as unknown as number },
    { id: 'b', label: 'B', group: 'G', count: -2 },
    { id: 'c', label: 'C', count: 1e300 },
    { id: 'd', label: 'D', count: 2.5 },
    { id: 'e', label: 'E', count: 7 },
  ];
  const r: LookResult = { ok: true, asked: [], sections, screens: [{ after: 'opened', text: 'view a', problems: [], section: 'a' }], notes: [] };
  const fitted = fitResult(r, 60_000);
  assert.deepEqual(fitted.sections, [{ id: 'a', label: 'A', group: 'G' }, { id: 'b', label: 'B', group: 'G' }, { id: 'c', label: 'C' }, { id: 'd', label: 'D' }, { id: 'e', label: 'E', count: 7 }]);
  assert.ok(lookText(fitted).split('\n').includes('sections: group "G" [a "A", b "B"], c "C", d "D", e "E" (count 7 when opened)'), lookText(fitted));
  const many: LookResult = { ...r, sections: Array.from({ length: 400 }, (_, i) => ({ id: `s${i}`, label: 'l'.repeat(60), group: `g${Math.floor(i / 10)}`, count: i + 1 })) };
  const small = fitResult(many, 4000);
  const text = lookText(small);
  assert.ok(text.length <= 4000, `${text.length}`);
  assert.ok(small.sections.length > 0 && small.sections.length < 400);
  assert.deepEqual(small.sections.map((s) => s.id), many.sections.slice(0, small.sections.length).map((s) => s.id));
  assert.match(text, new RegExp(`^sections: .* and ${400 - small.sections.length} more$`, 'm'));
  assert.match(text, /^screen 1: opened \[section a chosen\]$/m);
});
