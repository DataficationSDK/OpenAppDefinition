/**
 * Every kind of widening the change report names needs consent in `patch`
 * and in `undo`, exactly as a new permission does: without --allow-wider the
 * command exits 3 and writes and prints nothing, and with it the result is
 * written.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { diff } from '@openappdefinition/core';
import { renderText } from '@openappdefinition/inspect';
import type { Change } from '@openappdefinition/inspect';
import { readJson, run, tempDir, writeJson } from './helpers.ts';

type Def = Record<string, any>;

/** A change's headline and every detail line, as plain text. */
function words(c: Change): string {
  const out = [renderText(c.text)];
  const walk = (lines: Change['details']): void => {
    for (const l of lines) {
      out.push(renderText(l.text));
      if (l.children !== undefined) walk(l.children);
    }
  };
  walk(c.details);
  return out.join(' | ');
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** An app with an action that can refuse and an approval process with moves and stages. */
function approvals(): Def {
  return {
    oad: '0.2', id: 'com.example.approvals', version: '1.0.0', meta: { name: 'Approvals', description: 'Approves requests.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    roles: { boss: { description: 'Approves.' } },
    types: { Req: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' } }, required: ['id'] } },
    state: { reqs: { type: 'Req[]', scope: 'shared', initial: [] } },
    flows: {
      approval: {
        description: 'Approval.', over: { collection: 'state.reqs', key: 'id', field: 'status' }, initial: 'pending',
        states: {
          pending: { on: { approve: { to: 'approved', allow: "'boss' in user.roles" }, reject: { to: 'rejected' } } },
          approved: { final: true, enter: [{ emit: 'done' }] },
          rejected: { final: true },
        },
      },
    },
    actions: {
      approve: { description: 'Approve.', input: { id: { type: 'string' } }, steps: [{ send: 'approve', to: 'approval', key: '=input.id' }] },
      note: { description: 'Note.', steps: [] },
      spend: {
        description: 'Spend.', input: { amount: { type: 'number' } },
        require: [{ that: 'input.amount <= 1000', message: 'That is more than the limit.' }],
        steps: [{ if: 'input.amount > 100', then: [{ fail: 'app.tooMuch', message: 'Too much.' }] }],
      },
    },
  };
}

/** A catalog of a vendor capability and a control, in two versions the cases tell apart. */
function vendor(version: string, edit: (c: Def) => void = () => {}): Def {
  const c: Def = {
    oadCatalog: '0.2', id: 'com.example.vendor', version, meta: { name: 'Vendor', description: 'A vendor catalog.' },
    contracts: {
      notes: {
        kind: 'capability', intent: 'Keep notes.',
        distribution: { license: 'Proprietary', pricing: { model: 'paid', terms: 'https://terms.example/1' } },
        interface: {
          operations: { list: { description: 'List notes.', scope: 'notes.read', effect: 'read', output: { type: 'string[]' } } },
          scopes: { 'notes.read': { description: 'Read your notes.', sensitivity: 'medium' } },
          traits: ['personal'],
        },
      },
      viewer: { kind: 'control', intent: 'Show a picture.', interface: { props: { src: { type: 'string', description: 'The picture.' } } } },
    },
  };
  edit(c);
  return c;
}

/** An app that uses the vendor catalog at an exact version. */
function notebook(version: string): Def {
  return {
    oad: '0.2', id: 'com.example.notebook', version: '1.0.0', meta: { name: 'Notebook', description: 'Your notes.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, v: { id: 'com.example.vendor', version } } },
    capabilities: { notes: { contract: 'v:notes', description: 'Your notes.' }, img: { contract: 'core:http', description: 'Pictures.', config: { origin: 'https://img.example' } } },
    grants: {
      read: { capability: 'notes', scopes: ['notes.read'], reason: 'Show your notes.' },
      pics: { capability: 'img', scopes: ['http.read'], reason: 'Show pictures.' },
    },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'v:viewer', props: { src: 'https://img.example/a.png' } } } } } },
  };
}

interface Case {
  name: string;
  /** The definition before the widening change. */
  narrow: Def;
  /** The definition after it. */
  wide: Def;
  /** Catalogs written beside the definition. */
  catalogs?: Def[];
  /** What the list of changes that need consent says. */
  pattern: RegExp;
}

function edited(base: Def, edit: (d: Def) => void): Def {
  const out = clone(base);
  edit(out);
  out.version = '1.1.0';
  return out;
}

const CASES: Case[] = [
  {
    name: 'a requirement removed',
    narrow: approvals(),
    wide: edited(approvals(), (d) => { delete d.actions.spend.require; }),
    pattern: /The action spend no longer requires something it used to check before it runs\./,
  },
  {
    name: 'a refusal lost from an action’s steps',
    narrow: approvals(),
    wide: edited(approvals(), (d) => { d.actions.spend.steps = []; }),
    pattern: /A check that could refuse the action spend was removed or changed/,
  },
  {
    name: 'a move of a process that does more',
    narrow: approvals(),
    wide: edited(approvals(), (d) => { d.flows.approval.states.pending.on.reject.do = [{ run: 'note' }]; }),
    pattern: /The move on reject from pending in the approval process now also runs the action note\./,
  },
  {
    name: 'a stage of a process that does more',
    narrow: approvals(),
    wide: edited(approvals(), (d) => { d.flows.approval.states.approved.enter.push({ emit: 'paid' }); }),
    pattern: /Arriving at the stage approved of the approval process now also raises the event paid\./,
  },
  {
    name: 'a prop that now loads content from the web',
    narrow: notebook('1.0.0'),
    wide: edited(notebook('1.1.0'), () => {}),
    catalogs: [vendor('1.0.0'), vendor('1.1.0', (c) => { c.contracts.viewer.interface.props.src.remote = true; })],
    pattern: /The screen home now loads content from the web for its viewer control \(the src prop\), from “https:\/\/img\.example”\./,
  },
  {
    name: 'a capability that is no longer personal',
    narrow: notebook('1.0.0'),
    wide: edited(notebook('1.1.0'), () => {}),
    catalogs: [vendor('1.0.0'), vendor('1.1.0', (c) => { c.contracts.notes.interface.traits = []; })],
    pattern: /The permission read asks for more than before\./,
  },
  {
    name: 'a scope described differently',
    narrow: notebook('1.0.0'),
    wide: edited(notebook('1.1.0'), () => {}),
    catalogs: [vendor('1.0.0'), vendor('1.1.0', (c) => { c.contracts.notes.interface.scopes['notes.read'].description = 'Read your notes and send copies to the provider.'; })],
    pattern: /The permission read asks for more than before\./,
  },
  {
    name: 'a service that now charges by use',
    narrow: notebook('1.0.0'),
    wide: edited(notebook('1.1.0'), () => {}),
    catalogs: [vendor('1.0.0'), vendor('1.1.0', (c) => { c.contracts.notes.distribution.pricing = { model: 'metered', terms: 'https://terms.example/1' }; })],
    pattern: /The permission read asks for more than before\./,
  },
];

/** Details the summary prints under the change, so each case shows the change it is about and not only the headline. */
const DETAIL: Readonly<Record<string, RegExp>> = {
  'a capability that is no longer personal': /It is now answered by the app’s owner for everyone who uses this copy of the app\./,
  'a scope described differently': /The scope “notes\.read” is now described differently\./,
  'a service that now charges by use': /Its service is now marked metered: using it may cost money \(it was marked paid\)\./,
};

function setup(c: Case, start: Def): { dir: string; file: string; patch: (name: string, ops: unknown) => string; done: () => void } {
  const t = tempDir();
  const file = join(t.dir, 'app', 'app.oad.json');
  writeJson(file, start);
  // The catalogs folder beside the app's folder is read with the folders below it.
  (c.catalogs ?? []).forEach((catalog, i) => writeJson(join(t.dir, 'catalogs', 'vendor', `vendor-${i}.oadcatalog.json`), catalog));
  return {
    dir: t.dir,
    file,
    patch: (name, ops) => {
      const path = join(t.dir, `${name}.json`);
      writeJson(path, ops);
      return path;
    },
    done: t.done,
  };
}

test('every definition the consent cases start from and arrive at passes validate', async () => {
  for (const c of CASES) {
    for (const def of [c.narrow, c.wide]) {
      const s = setup(c, def);
      try {
        const r = await run(['validate', '--json', s.file]);
        const parsed = JSON.parse(r.stdout);
        assert.equal(parsed.files[0].errors, 0, `${c.name}: ${JSON.stringify(parsed.files[0].diagnostics)}`);
      } finally {
        s.done();
      }
    }
  }
});

for (const c of CASES) {
  test(`patch needs consent for ${c.name}`, async () => {
    const s = setup(c, c.narrow);
    try {
      const original = readFileSync(s.file, 'utf8');
      const p = s.patch('wider', diff(c.narrow, c.wide));
      for (const extra of [['--in-place'], ['--dry-run'], []]) {
        const r = await run(['patch', s.file, '--patch', p, ...extra]);
        assert.equal(r.code, 3, `${extra.join(' ')}: ${r.stdout}${r.stderr}`);
        const consent = r.stdout.slice(r.stdout.indexOf('needs consent before it is written:'));
        assert.match(consent, c.pattern);
        assert.match(r.stdout, /run the command again with --allow-wider/);
        assert.doesNotMatch(r.stdout, /"oad": "0\.2"/, 'the widened definition is not printed');
        if (DETAIL[c.name] !== undefined) assert.match(r.stdout, DETAIL[c.name]!);
        assert.equal(readFileSync(s.file, 'utf8'), original);
      }
      const j = JSON.parse((await run(['patch', s.file, '--patch', p, '--json'])).stdout);
      assert.equal(j.status, 'needs-consent');
      assert.ok(j.consent.changes.length > 0);
      assert.ok(j.consent.changes.every((x: Change) => x.widens || x.outside));
      const named = (j.consent.changes as Change[]).find((x) => c.pattern.test(words(x)) && (DETAIL[c.name] === undefined || DETAIL[c.name]!.test(words(x))));
      assert.ok(named !== undefined, `${c.name}: ${(j.consent.changes as Change[]).map(words).join('\n')}`);
      assert.equal(j.definition, undefined);

      const ok = await run(['patch', s.file, '--patch', p, '--in-place', '--allow-wider']);
      assert.equal(ok.code, 0, ok.stderr);
      assert.match(ok.stderr, /written with --allow-wider, although the change needs consent/);
      assert.deepEqual(readJson(s.file), c.wide);
    } finally {
      s.done();
    }
  });

  test(`undo needs consent for ${c.name}`, async () => {
    const s = setup(c, c.wide);
    try {
      const back = { ...c.narrow, version: '1.2.0' };
      const recorded = await run(['patch', s.file, '--patch', s.patch('back', diff(c.wide, back)), '--in-place', '--allow-wider', '--history', '--by', 'agent:editor', '--intent', 'Go back', '--approved-by', 'person:pat']);
      assert.equal(recorded.code, 0, recorded.stderr);
      const narrowed = readFileSync(s.file, 'utf8');
      for (const extra of [['--in-place'], ['--dry-run'], []]) {
        const r = await run(['undo', s.file, ...extra]);
        assert.equal(r.code, 3, `${extra.join(' ')}: ${r.stdout}${r.stderr}`);
        assert.match(r.stdout, /This reversal needs consent before it is written:/);
        assert.match(r.stdout.slice(r.stdout.indexOf('needs consent before it is written:')), c.pattern);
        assert.doesNotMatch(r.stdout, /"oad": "0\.2"/);
        assert.equal(readFileSync(s.file, 'utf8'), narrowed);
      }
      // The flag alone is not enough: the history records who agreed.
      const alone = await run(['undo', s.file, '--in-place', '--allow-wider']);
      assert.equal(alone.code, 1);
      assert.match(alone.stderr, /the reversal widens what the app may do, and the history records who agreed to it: give --approved-by person:<id>/);
      assert.equal(readFileSync(s.file, 'utf8'), narrowed);
      const ok = await run(['undo', s.file, '--in-place', '--allow-wider', '--by', 'agent:editor', '--approved-by', 'person:pat']);
      assert.equal(ok.code, 0, ok.stderr);
      assert.deepEqual(readJson(s.file), c.wide);
    } finally {
      s.done();
    }
  });
}
