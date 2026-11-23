import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyPatch, digest, replayHistory } from '@openappdefinition/core';
import { copyExample, readJson, repo, run, tempDir, writeJson } from './helpers.ts';

const RENAME = [
  { op: 'replace', path: '/meta/name', value: 'Trip Savings Plus' },
  { op: 'replace', path: '/version', value: '1.0.1' },
];

const NEW_GRANT = [
  { op: 'add', path: '/grants/moreNotices', value: { capability: 'notify', scopes: ['notify.self'], reason: 'More notices.', required: false } },
  { op: 'replace', path: '/version', value: '1.1.0' },
];

const NEW_CALL = [
  { op: 'add', path: '/actions/setGoal/steps/5', value: { call: 'notify.send', with: { title: 'Goal changed', body: 'You changed the goal.', view: 'home' } } },
  { op: 'replace', path: '/version', value: '1.1.0' },
];

const WIDER_SCOPE = [
  { op: 'add', path: '/grants/readSavingsDeposits/scopes/-', value: 'balance.read' },
  { op: 'replace', path: '/version', value: '1.1.0' },
];

const NARROWER_SCOPE = [
  { op: 'remove', path: '/grants/readSavingsDeposits/scopes/1' },
  { op: 'replace', path: '/version', value: '1.2.0' },
];

const BROKEN = [
  { op: 'add', path: '/actions/oops', value: { description: 'Oops.', steps: [{ set: 'state.nowhere', to: 1 }] } },
  { op: 'replace', path: '/version', value: '1.0.1' },
];

/** A copy of trip-savings in a fresh folder, and a place for patches. */
function setup(): { dir: string; file: string; patch: (name: string, ops: unknown) => string; done: () => void } {
  const t = tempDir();
  const file = copyExample(t.dir, 'trip-savings');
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

test('a patch that applies cleanly is checked, summarized and printed without writing anything', async () => {
  const s = setup();
  try {
    const original = readFileSync(s.file, 'utf8');
    const r = await run(['patch', s.file, '--patch', s.patch('rename', RENAME)]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), applyPatch(JSON.parse(original), RENAME as never));
    assert.match(r.stderr, /Changed: The app is now called “Trip Savings Plus”/);
    assert.equal(readFileSync(s.file, 'utf8'), original);
    assert.deepEqual(readdirSync(join(s.dir, 'trip-savings')), ['trip-savings.oad.json']);
  } finally {
    s.done();
  }
});

test('--out writes the result to the named file and --in-place replaces the original', async () => {
  const s = setup();
  try {
    const out = join(s.dir, 'out', 'renamed.oad.json');
    writeFileSync(join(s.dir, 'placeholder'), '');
    const original = readFileSync(s.file, 'utf8');
    const missingDir = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--out', out]);
    assert.equal(missingDir.code, 2, 'the output folder does not exist');
    const outFile = join(s.dir, 'renamed.oad.json');
    const a = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--out', outFile]);
    assert.equal(a.code, 0, a.stderr);
    assert.match(a.stdout, /Wrote .*renamed\.oad\.json\./);
    assert.equal(readJson(outFile).meta.name, 'Trip Savings Plus');
    assert.equal(readFileSync(s.file, 'utf8'), original);
    const b = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--in-place']);
    assert.equal(b.code, 0, b.stderr);
    assert.equal(readJson(s.file).meta.name, 'Trip Savings Plus');
    // No temporary files are left behind.
    assert.deepEqual(readdirSync(join(s.dir, 'trip-savings')), ['trip-savings.oad.json']);
  } finally {
    s.done();
  }
});

test('a patch that does not apply exits 1 and writes nothing', async () => {
  const s = setup();
  try {
    const original = readFileSync(s.file, 'utf8');
    const r = await run(['patch', s.file, '--patch', s.patch('bad', [{ op: 'replace', path: '/nope/deeper', value: 1 }]), '--in-place']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the patch does not apply: operation 0: .*\(patch\.pathNotFound\); nothing was written/);
    assert.equal(readFileSync(s.file, 'utf8'), original);
    const notArray = await run(['patch', s.file, '--patch', s.patch('obj', { op: 'add' }), '--in-place']);
    assert.equal(notArray.code, 1);
    assert.match(notArray.stderr, /patch\.invalidOperation/);
    const failedTest = await run(['patch', s.file, '--patch', s.patch('test', [{ op: 'test', path: '/version', value: '9.9.9' }]), '--in-place']);
    assert.equal(failedTest.code, 1);
    assert.match(failedTest.stderr, /patch\.testFailed/);
    assert.equal(readFileSync(s.file, 'utf8'), original);
  } finally {
    s.done();
  }
});

test('a patch whose result fails its checks writes nothing and prints the diagnostics', async () => {
  const s = setup();
  try {
    const original = readFileSync(s.file, 'utf8');
    const r = await run(['patch', s.file, '--patch', s.patch('broken', BROKEN), '--in-place', '--allow-wider']);
    assert.equal(r.code, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /error write\.invalidTarget at \/actions\/oops\/steps\/0\/set: /);
    assert.match(r.stderr, /the result fails its checks after the change \(1 error, 0 warnings\); nothing was written/);
    assert.equal(readFileSync(s.file, 'utf8'), original);
    const j = await run(['patch', s.file, '--patch', s.patch('broken', BROKEN), '--json']);
    assert.equal(j.code, 1);
    const parsed = JSON.parse(j.stdout);
    assert.equal(parsed.status, 'invalid');
    assert.equal(parsed.diagnostics[0].code, 'write.invalidTarget');
  } finally {
    s.done();
  }
});

for (const [what, ops, pattern] of [
  ['adds a grant request', NEW_GRANT, /It asks for a new permission: more notices\./],
  ['adds a new outside call', NEW_CALL, /notify/],
  ['widens a scope', WIDER_SCOPE, /asks for more than before/],
] as const) {
  test(`a patch that ${what} needs --allow-wider: exit 3 without it, written with it`, async () => {
    const s = setup();
    try {
      const original = readFileSync(s.file, 'utf8');
      const p = s.patch('wider', ops);
      for (const extra of [['--in-place'], ['--dry-run'], []]) {
        const r = await run(['patch', s.file, '--patch', p, ...extra]);
        assert.equal(r.code, 3, `${extra.join(' ')}: ${r.stderr}`);
        assert.match(r.stdout, /needs consent before it is written:/);
        assert.match(r.stdout, pattern);
        assert.match(r.stdout, /run the command again with --allow-wider/);
        assert.doesNotMatch(r.stdout, /"oad": "0\.2"/, 'the widened definition is not printed either');
        assert.equal(readFileSync(s.file, 'utf8'), original);
      }
      const j = await run(['patch', s.file, '--patch', p, '--json']);
      assert.equal(j.code, 3);
      const parsed = JSON.parse(j.stdout);
      assert.equal(parsed.status, 'needs-consent');
      assert.equal(parsed.consent.needed, true);
      assert.equal(parsed.consent.given, false);
      assert.ok(parsed.consent.changes.length > 0);
      assert.ok(parsed.consent.changes.every((c: { widens: boolean; outside: boolean }) => c.widens || c.outside));
      assert.equal(parsed.definition, undefined);

      const ok = await run(['patch', s.file, '--patch', p, '--in-place', '--allow-wider']);
      assert.equal(ok.code, 0, ok.stderr);
      assert.match(ok.stderr, /written with --allow-wider, although the change needs consent/);
      assert.deepEqual(readJson(s.file), applyPatch(JSON.parse(original), ops as never));
    } finally {
      s.done();
    }
  });
}

test('a narrowing change needs no consent', async () => {
  const s = setup();
  try {
    const r = await run(['patch', s.file, '--patch', s.patch('wider', WIDER_SCOPE), '--in-place', '--allow-wider']);
    assert.equal(r.code, 0, r.stderr);
    const n = await run(['patch', s.file, '--patch', s.patch('narrower', NARROWER_SCOPE), '--in-place']);
    assert.equal(n.code, 0, n.stderr);
    assert.match(n.stdout, /no longer covers “balance\.read”/);
  } finally {
    s.done();
  }
});

test('a patch to a definition that fails its checks needs consent, since the change cannot be compared', async () => {
  const s = setup();
  try {
    const doc = readJson(s.file);
    doc.actions.oops = { description: 'Oops.', steps: [{ set: 'state.nowhere', to: 1 }] };
    writeJson(s.file, doc);
    const fix = s.patch('fix', [{ op: 'remove', path: '/actions/oops' }]);
    const r = await run(['patch', s.file, '--patch', fix, '--in-place']);
    assert.equal(r.code, 3);
    assert.match(r.stdout, /fails its checks before the change/);
    const ok = await run(['patch', s.file, '--patch', fix, '--in-place', '--allow-wider']);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(readJson(s.file).actions.oops, undefined);
  } finally {
    s.done();
  }
});

test('a patch that uses a catalog no folder holds is refused with a hint about --registry', async () => {
  const s = setup();
  try {
    const p = s.patch('uses', [{ op: 'add', path: '/uses/catalogs/charts', value: { id: 'com.example.charts', version: '^1.0.0' } }, { op: 'replace', path: '/version', value: '1.0.1' }]);
    const r = await run(['patch', s.file, '--patch', p, '--in-place']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /error uses\.catalogNotFound at \/uses\/catalogs\/charts: /);
    assert.match(r.stderr, /^hint: none of the folders searched holds the catalog com\.example\.charts; --registry <dir> adds a folder to search$/m);
    const j = await run(['patch', s.file, '--patch', p, '--json']);
    assert.equal(JSON.parse(j.stdout).hint, undefined);
  } finally {
    s.done();
  }
});

test('--dry-run never writes, even with --allow-wider', async () => {
  const s = setup();
  try {
    const original = readFileSync(s.file, 'utf8');
    const r = await run(['patch', s.file, '--patch', s.patch('wider', NEW_GRANT), '--in-place', '--allow-wider', '--dry-run', '--history', '--by', 'agent:editor', '--intent', 'More notices', '--approved-by', 'person:pat']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Dry run: nothing was written\./);
    assert.equal(readFileSync(s.file, 'utf8'), original);
    assert.deepEqual(readdirSync(join(s.dir, 'trip-savings')), ['trip-savings.oad.json']);
  } finally {
    s.done();
  }
});

test('--in-place leaves the original intact when the result is refused', async () => {
  const s = setup();
  try {
    const original = readFileSync(s.file, 'utf8');
    for (const [ops, code] of [[BROKEN, 1], [NEW_GRANT, 3], [[{ op: 'remove', path: '/missing' }], 1]] as const) {
      const r = await run(['patch', s.file, '--patch', s.patch('p', ops), '--in-place']);
      assert.equal(r.code, code);
      assert.equal(readFileSync(s.file, 'utf8'), original);
      assert.deepEqual(readdirSync(join(s.dir, 'trip-savings')), ['trip-savings.oad.json']);
    }
  } finally {
    s.done();
  }
});

test('the patch can be read from standard input', async () => {
  const s = setup();
  try {
    const r = await run(['patch', s.file, '--patch', '-', '--in-place'], { stdin: JSON.stringify(RENAME) });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readJson(s.file).meta.name, 'Trip Savings Plus');
    const bad = await run(['patch', s.file, '--patch', '-'], { stdin: 'not json' });
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /the patch on standard input: not JSON/);
  } finally {
    s.done();
  }
});

test('--json prints the outcome, with the definition when it is not written', async () => {
  const s = setup();
  try {
    const r = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--json']);
    assert.equal(r.code, 0);
    const parsed = JSON.parse(r.stdout);
    assert.equal(parsed.status, 'printed');
    assert.equal(parsed.definition.meta.name, 'Trip Savings Plus');
    assert.ok(Array.isArray(parsed.change.changes));
    const w = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--json', '--in-place']);
    const written = JSON.parse(w.stdout);
    assert.equal(written.status, 'written');
    assert.equal(written.definition, undefined);
  } finally {
    s.done();
  }
});

test('patch option rules are enforced', async () => {
  const s = setup();
  try {
    const p = s.patch('rename', RENAME);
    const cases: [string[], RegExp][] = [
      [['patch', s.file], /--patch <file> is required/],
      [['patch', s.file, '--patch', p, '--out', 'x.oad.json', '--in-place'], /not both/],
      [['patch', s.file, '--patch', p, '--history', '--in-place', '--intent', 'x'], /--history needs --by/],
      [['patch', s.file, '--patch', p, '--history', '--in-place', '--by', 'agent:a'], /--history needs --intent/],
      [['patch', s.file, '--patch', p, '--history', '--in-place', '--by', 'robot:a', '--intent', 'x'], /--by must be person:<id> or agent:<id>/],
      [['patch', s.file, '--patch', p, '--history', '--by', 'agent:a', '--intent', 'x'], /--history needs --out or --in-place/],
      [['patch', s.file, '--patch', p, '--by', 'agent:a'], /--by is used only with --history/],
      [['patch', s.file, '--patch', p, '--keep-version'], /--keep-version is used only with --history/],
      [['patch', s.file, '--patch', p, '--out', '--in-place'], /--out needs a value/],
      [['patch', s.file, '--patch', p, '--approved-by', 'person:pat'], /--approved-by is used only with --history/],
      [['patch', s.file, '--patch', p, '--history', '--in-place', '--by', 'agent:a', '--intent', 'x', '--approved-by', 'person:pat'], /used only with --allow-wider/],
      [['patch', s.file, '--patch', p, '--history', '--in-place', '--by', 'agent:a', '--intent', 'x', '--allow-wider', '--approved-by', 'agent:a'], /--approved-by must be person:<id>: only a person can agree to a change/],
      [['patch', s.file, '--patch', p, '--history', '--in-place', '--by', 'agent:a', '--intent', 'x', '--allow-wider', '--approved-by', 'person:\u001b[2J'], /--approved-by: the id may not contain control characters/],
    ];
    for (const [argv, pattern] of cases) {
      const r = await run(argv);
      assert.equal(r.code, 2, argv.join(' '));
      assert.match(r.stderr, pattern);
    }
  } finally {
    s.done();
  }
});

test('--history starts a self-contained history whose first entry records the existing definition, then appends, verifying by replay', async () => {
  const s = setup();
  try {
    const original = readJson(s.file);
    const historyFile = join(s.dir, 'trip-savings', 'trip-savings.oad.history.json');
    const a = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--in-place', '--history', '--by', 'person:ana', '--intent', 'Call it Plus']);
    assert.equal(a.code, 0, a.stderr);
    assert.match(a.stdout, /Started the history .*trip-savings\.oad\.history\.json \(2 entries\)\./);
    assert.deepEqual(readdirSync(join(s.dir, 'trip-savings')).sort(), ['trip-savings.oad.history.json', 'trip-savings.oad.json'], 'no other file is written');
    const h1 = readJson(historyFile);
    assert.deepEqual(Object.keys(h1), ['oadHistory', 'id', 'entries'], 'no base');
    assert.equal(h1.id, 'com.example.trip-savings');
    assert.equal(h1.entries.length, 2);
    const [start, change] = h1.entries;
    assert.deepEqual(start.patch, [{ op: 'add', path: '', value: original }]);
    assert.equal(start.intent, 'Recorded the existing definition as the start of its history');
    assert.equal(start.version, '1.0.0');
    assert.deepEqual(start.by, { kind: 'person', id: 'ana' });
    assert.equal(start.digest, await digest(original));
    assert.equal(change.version, '1.0.1');
    for (const e of h1.entries) assert.match(e.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
    assert.deepEqual(change.by, { kind: 'person', id: 'ana' });
    assert.equal(change.intent, 'Call it Plus');
    assert.equal(change.digest, await digest(readJson(s.file)));
    assert.deepEqual(applyPatch(original, change.patch), readJson(s.file));
    const first = await replayHistory(h1);
    assert.equal(first.ok, true, 'the history rebuilds the definition from nothing');
    assert.deepEqual(first.document, readJson(s.file));

    // A change that needs consent is recorded only with the person who agreed to it.
    const wider = ['patch', s.file, '--patch', s.patch('wider', WIDER_SCOPE), '--in-place', '--allow-wider', '--history', '--by', 'agent:editor', '--intent', 'Read balances too'];
    const unapproved = await run(wider);
    assert.equal(unapproved.code, 1);
    assert.match(unapproved.stderr, /the change needs consent, and the history records who agreed to it: give --approved-by person:<id>.*; nothing was written/);
    assert.equal(readJson(historyFile).entries.length, 2);
    const b = await run([...wider, '--approved-by', 'person:pat']);
    assert.equal(b.code, 0, b.stderr);
    assert.match(b.stdout, /Updated the history .* \(3 entries\)\./);
    const h2 = readJson(historyFile);
    assert.equal(h2.entries.length, 3);
    assert.deepEqual(h2.entries[2].by, { kind: 'agent', id: 'editor' });
    assert.deepEqual(h2.entries[2].approvedBy, { kind: 'person', id: 'pat' });
    assert.equal(h2.entries[1].approvedBy, undefined, 'a change that needed no consent records no approval');
    const replay = await replayHistory(h2);
    assert.equal(replay.ok, true);
    assert.deepEqual(replay.document, readJson(s.file));
  } finally {
    s.done();
  }
});

test('a history that carries a base document reference is neither extended nor undone', async () => {
  const s = setup();
  try {
    const original = readJson(s.file);
    const historyFile = join(s.dir, 'trip-savings', 'trip-savings.oad.history.json');
    const renamed = applyPatch(original, RENAME as never);
    const history = {
      oadHistory: '0.2',
      id: 'com.example.trip-savings',
      base: { version: '1.0.0', digest: await digest(original) },
      entries: [{ version: '1.0.1', at: '2026-01-01T00:00:00Z', by: { kind: 'person', id: 'ana' }, intent: 'Rename', patch: RENAME, digest: await digest(renamed) }],
    };
    writeJson(historyFile, history);
    writeJson(s.file, renamed);
    const text = readFileSync(historyFile, 'utf8');
    const next = s.patch('next', [{ op: 'replace', path: '/version', value: '1.0.2' }]);
    const p = await run(['patch', s.file, '--patch', next, '--in-place', '--history', '--by', 'agent:a', '--intent', 'Bump']);
    assert.equal(p.code, 1);
    assert.match(p.stderr, /starts from a base document that it does not hold, so it cannot be replayed here/);
    const u = await run(['undo', s.file, '--in-place']);
    assert.equal(u.code, 1);
    assert.match(u.stderr, /starts from a base document that it does not hold/);
    assert.equal(readFileSync(historyFile, 'utf8'), text);
    assert.deepEqual(readJson(s.file), renamed);
  } finally {
    s.done();
  }
});

test('--history refuses an unchanged version unless --keep-version is given', async () => {
  const s = setup();
  try {
    const same = s.patch('same', [{ op: 'replace', path: '/meta/name', value: 'Renamed' }]);
    const args = ['patch', s.file, '--patch', same, '--in-place', '--history', '--by', 'agent:a', '--intent', 'Rename'];
    const r = await run(args);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the version is still "1\.0\.0": raise it in the patch, or pass --keep-version/);
    assert.equal(readJson(s.file).meta.name, 'Trip savings');
    const k = await run([...args, '--keep-version']);
    assert.equal(k.code, 0, k.stderr);
    assert.equal(readJson(s.file).meta.name, 'Renamed');
  } finally {
    s.done();
  }
});

test('a history that does not reproduce the current file is not extended', async () => {
  const s = setup();
  try {
    const historyFile = join(s.dir, 'trip-savings', 'trip-savings.oad.history.json');
    const first = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--in-place', '--history', '--by', 'agent:a', '--intent', 'Rename']);
    assert.equal(first.code, 0, first.stderr);
    // Someone edits the file by hand, outside the history.
    const doc = readJson(s.file);
    doc.meta.description = 'Edited by hand.';
    writeJson(s.file, doc);
    const before = readFileSync(historyFile, 'utf8');
    const next = s.patch('next', [{ op: 'replace', path: '/version', value: '1.0.2' }]);
    const r = await run(['patch', s.file, '--patch', next, '--in-place', '--history', '--by', 'agent:a', '--intent', 'Bump']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the history does not reproduce the current file/);
    assert.equal(readFileSync(historyFile, 'utf8'), before);
    assert.equal(readJson(s.file).version, '1.0.1');

    // A tampered entry digest is caught by the replay.
    const h = JSON.parse(before);
    h.entries[0].digest = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    writeJson(historyFile, h);
    doc.meta.description = readJson(join(repo, 'examples/trip-savings/trip-savings.oad.json')).meta.description;
    writeJson(s.file, doc);
    const t2 = await run(['patch', s.file, '--patch', next, '--in-place', '--history', '--by', 'agent:a', '--intent', 'Bump']);
    assert.equal(t2.code, 1);
    assert.match(t2.stderr, /history\.digestMismatch/);
    assert.equal(readJson(historyFile).entries[0].digest, 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  } finally {
    s.done();
  }
});

test('undo reverts the last entry, shortens the history and prints the summary of the reversal', async () => {
  const s = setup();
  try {
    const original = readFileSync(s.file, 'utf8');
    const historyFile = join(s.dir, 'trip-savings', 'trip-savings.oad.history.json');
    const a = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--in-place', '--history', '--by', 'agent:a', '--intent', 'Rename']);
    assert.equal(a.code, 0, a.stderr);
    const renamed = readJson(s.file);

    const printed = await run(['undo', s.file]);
    assert.equal(printed.code, 0, printed.stderr);
    assert.deepEqual(JSON.parse(printed.stdout), JSON.parse(original));
    assert.match(printed.stderr, /Changed: The app is now called “Trip savings”/);
    assert.deepEqual(readJson(s.file), renamed, 'printing writes nothing');

    const dry = await run(['undo', s.file, '--in-place', '--dry-run']);
    assert.equal(dry.code, 0);
    assert.deepEqual(readJson(s.file), renamed);

    const u = await run(['undo', s.file, '--in-place']);
    assert.equal(u.code, 0, u.stderr);
    assert.deepEqual(readJson(s.file), JSON.parse(original));
    assert.equal(readJson(historyFile).entries.length, 1);
    assert.match(u.stdout, /Updated the history .* \(1 entry\): its last entry was removed\./);

    // The first entry records where the history starts; there is nothing before it.
    const again = await run(['undo', s.file, '--in-place']);
    assert.equal(again.code, 1);
    assert.match(again.stderr, /only its first entry, which records where it starts; there is nothing before it to go back to/);
    assert.deepEqual(readJson(s.file), JSON.parse(original));
  } finally {
    s.done();
  }
});

test('undo that brings back a permission needs --allow-wider and a person who approved, and is recorded as an entry of its own', async () => {
  const s = setup();
  try {
    const hist = ['--in-place', '--history', '--by', 'agent:a'];
    assert.equal((await run(['patch', s.file, '--patch', s.patch('wider', WIDER_SCOPE), ...hist, '--intent', 'Wider', '--allow-wider', '--approved-by', 'person:pat'])).code, 0);
    assert.equal((await run(['patch', s.file, '--patch', s.patch('narrower', NARROWER_SCOPE), ...hist, '--intent', 'Narrower'])).code, 0);
    const narrowed = readFileSync(s.file, 'utf8');
    const r = await run(['undo', s.file, '--in-place']);
    assert.equal(r.code, 3);
    assert.match(r.stdout, /This reversal needs consent before it is written:/);
    assert.match(r.stdout, /asks for more than before/);
    assert.equal(readFileSync(s.file, 'utf8'), narrowed);
    const historyFile = join(s.dir, 'trip-savings', 'trip-savings.oad.history.json');
    const before = readFileSync(historyFile, 'utf8');
    for (const [extra, pattern] of [
      [['--allow-wider'], /give --approved-by person:<id>, the person who approved it/],
      [['--allow-wider', '--approved-by', 'person:pat'], /give --by person:<id> or --by agent:<id>, who takes the change back/],
    ] as const) {
      const refused = await run(['undo', s.file, '--in-place', ...extra]);
      assert.equal(refused.code, 1, extra.join(' '));
      assert.match(refused.stderr, pattern);
      assert.equal(readFileSync(s.file, 'utf8'), narrowed);
      assert.equal(readFileSync(historyFile, 'utf8'), before);
    }
    const ok = await run(['undo', s.file, '--in-place', '--allow-wider', '--by', 'agent:a', '--approved-by', 'person:pat']);
    assert.equal(ok.code, 0, ok.stderr);
    assert.ok(readJson(s.file).grants.readSavingsDeposits.scopes.includes('balance.read'));
    assert.match(ok.stdout, /Updated the history .* \(4 entries\): the reversal is recorded as a new entry, approved by person:pat\./);
    // The widening reversal is recorded, not erased: the entry holds the inverse patch, what it takes back and who agreed.
    const history = readJson(historyFile);
    assert.equal(history.entries.length, 4);
    const entry = history.entries[3];
    assert.deepEqual(entry.by, { kind: 'agent', id: 'a' });
    assert.deepEqual(entry.approvedBy, { kind: 'person', id: 'pat' });
    assert.match(entry.intent, /^Took back the change recorded for version .*: Narrower$/);
    assert.ok(entry.patch.length > 0);
    assert.deepEqual((await replayHistory(history)).document, readJson(s.file), 'the history still reproduces the file');
    const usage = await run(['undo', s.file, '--approved-by', 'person:pat']);
    assert.equal(usage.code, 2);
    assert.match(usage.stderr, /--approved-by .* is used only with --allow-wider/);
  } finally {
    s.done();
  }
});

test('undo --out writes the reverted definition and its history beside the named file', async () => {
  const s = setup();
  try {
    const original = readJson(s.file);
    assert.equal((await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--in-place', '--history', '--by', 'agent:a', '--intent', 'Rename'])).code, 0);
    const out = join(s.dir, 'trip-savings', 'reverted.oad.json');
    const r = await run(['undo', s.file, '--out', out]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(readJson(out), original);
    const shortened = readJson(join(s.dir, 'trip-savings', 'reverted.oad.history.json'));
    assert.equal(shortened.entries.length, 1);
    assert.deepEqual((await replayHistory(shortened)).document, original, 'the shortened history replays on its own');
    assert.ok(!existsSync(join(s.dir, 'trip-savings', 'reverted.oad.history.base.json')));
    assert.equal(readJson(join(s.dir, 'trip-savings', 'trip-savings.oad.history.json')).entries.length, 2, 'the original history is untouched');
    const twice = await run(['undo', s.file, '--out', out]);
    assert.equal(twice.code, 1);
    assert.match(twice.stderr, /already exists; it is not replaced/);
  } finally {
    s.done();
  }
});

test('undo without a history says there is nothing to undo', async () => {
  const s = setup();
  try {
    const r = await run(['undo', s.file, '--in-place']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /there is no history beside .*, so there is nothing to undo/);
  } finally {
    s.done();
  }
});

test('a history started beside a definition can be read by no more people than the definition', async () => {
  const s = setup();
  try {
    chmodSync(s.file, 0o600);
    const r = await run(['patch', s.file, '--patch', s.patch('rename', RENAME), '--in-place', '--history', '--by', 'agent:a', '--intent', 'Rename']);
    assert.equal(r.code, 0, r.stderr);
    const historyFile = join(s.dir, 'trip-savings', 'trip-savings.oad.history.json');
    assert.equal(statSync(historyFile).mode & 0o777, 0o600);
    assert.equal(statSync(s.file).mode & 0o777, 0o600, 'the definition keeps its bits');
    // An existing history keeps its own bits.
    chmodSync(historyFile, 0o640);
    const next = await run(['patch', s.file, '--patch', s.patch('next', [{ op: 'replace', path: '/version', value: '9.0.0' }]), '--in-place', '--history', '--by', 'agent:a', '--intent', 'Bump']);
    assert.equal(next.code, 0, next.stderr);
    assert.equal(statSync(historyFile).mode & 0o777, 0o640);
  } finally {
    s.done();
  }
});
