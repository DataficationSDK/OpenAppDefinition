/**
 * The copies a file carries are cargo for every command that reads, prints
 * or rewrites a definition: rewrites keep them byte for byte, a patch never
 * addresses them, no history holds them, no output prints one whole, and a
 * rewrite that leaves them out of step with the references says so.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, makeAssetEntry } from '@openappdefinition/core';
import { COIN, LEDGER_MARKER, def, ledger, tripFolder, write } from './carried-app.ts';
import { readJson, run, tempDir } from './helpers.ts';
import { assertNoPictureData, png } from './pictures-app.ts';

/** The trip app packed in place in its own folder, with the text of its copies as written. */
async function packedInPlace(dir: string): Promise<{ cwd: string; file: string; copies: () => string }> {
  tripFolder(dir, true);
  const cwd = join(dir, 'trip');
  const r = await run(['pack', 'trip.oad.json', '--in-place'], { cwd });
  assert.equal(r.code, 0, r.stderr);
  const file = join(cwd, 'trip.oad.json');
  // The copies as text: everything from the member included to the end of the file.
  const copies = (): string => {
    const text = readFileSync(file, 'utf8');
    const at = text.indexOf('\n  "included": [');
    assert.ok(at > 0, 'the file carries its copies');
    return text.slice(at);
  };
  return { cwd, file, copies };
}

function patchFile(cwd: string, ops: unknown): string {
  const path = join(cwd, 'edit.json');
  writeFileSync(path, JSON.stringify(ops));
  return path;
}

test('a patch, an undo and an added picture keep the copies byte for byte, as the last member', async () => {
  const { dir, done } = tempDir();
  try {
    const { cwd, file, copies } = await packedInPlace(dir);
    const carried = copies();
    const edit = patchFile(cwd, [{ op: 'replace', path: '/meta/description', value: 'A trip, edited.' }, { op: 'replace', path: '/version', value: '1.0.1' }]);
    const p = await run(['patch', 'trip.oad.json', '--patch', edit, '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Say it was edited'], { cwd });
    assert.equal(p.code, 0, p.stderr);
    assert.equal(copies(), carried);
    assert.equal(readJson(file).meta.description, 'A trip, edited.');
    const history = readFileSync(join(cwd, 'trip.oad.history.json'), 'utf8');
    assert.doesNotMatch(history, /"included"/, 'no history entry holds a carried copy');
    assert.ok(!history.includes(LEDGER_MARKER));

    const u = await run(['undo', 'trip.oad.json', '--in-place'], { cwd });
    assert.equal(u.code, 0, u.stderr);
    assert.equal(copies(), carried);
    assert.equal(readJson(file).meta.description, 'The app com.example.trip.');

    writeFileSync(join(cwd, 'logo.png'), png(4, 4));
    const a = await run(['asset', 'add', 'trip.oad.json', 'logo', 'logo.png', '--no-shrink', '--by', 'agent:editor'], { cwd });
    assert.equal(a.code, 0, a.stderr);
    const keys = Object.keys(readJson(file));
    assert.deepEqual(keys.slice(-2), ['assets', 'included'], 'the app\'s pictures, then the copies');
    assert.equal(copies().slice(copies().indexOf('\n  "included": [')), carried);

    const r = await run(['asset', 'remove', 'trip.oad.json', 'logo', '--by', 'agent:editor'], { cwd });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(copies(), carried);
    assert.equal((await run(['validate', 'trip.oad.json'], { cwd })).code, 0);
  } finally {
    done();
  }
});

test('a history written before the file carried copies still verifies, and the digest is the same for both forms', async () => {
  const { dir, done } = tempDir();
  try {
    tripFolder(dir, true);
    const cwd = join(dir, 'trip');
    const first = patchFile(cwd, [{ op: 'replace', path: '/version', value: '1.0.1' }]);
    assert.equal((await run(['patch', 'trip.oad.json', '--patch', first, '--in-place', '--history', '--by', 'agent:editor', '--intent', 'First'], { cwd })).code, 0);
    const plain = (await run(['digest', 'trip.oad.json'], { cwd })).stdout.trim();
    assert.equal((await run(['pack', 'trip.oad.json', '--in-place'], { cwd })).code, 0);
    assert.equal((await run(['digest', 'trip.oad.json'], { cwd })).stdout.trim(), plain);
    assert.equal((await run(['digest', 'trip.oad.json', '--verify', plain], { cwd })).code, 0);
    const second = patchFile(cwd, [{ op: 'replace', path: '/version', value: '1.0.2' }]);
    const r = await run(['patch', 'trip.oad.json', '--patch', second, '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Second'], { cwd });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Updated the history .* \(3 entries\)/);
  } finally {
    done();
  }
});

test('a patch that addresses the copies is refused, in words that name pack and unpack', async () => {
  const { dir, done } = tempDir();
  try {
    const { cwd, file } = await packedInPlace(dir);
    const before = readFileSync(file, 'utf8');
    const whole = { ...readJson(file), version: '2.0.0' };
    const cases: [unknown, string][] = [
      [[{ op: 'replace', path: '/included/0/meta/description', value: 'x' }], '/included/0/meta/description'],
      [[{ op: 'remove', path: '/included' }], '/included'],
      [[{ op: 'copy', from: '/included/0/id', path: '/meta/name' }], '/included/0/id'],
      [[{ op: 'replace', path: '', value: whole }], '/included'],
    ];
    for (const [ops, at] of cases) {
      const r = await run(['patch', 'trip.oad.json', '--patch', patchFile(cwd, ops), '--in-place'], { cwd });
      assert.equal(r.code, 1, at);
      assert.equal(r.stderr, `oad: trip.oad.json: the patch addresses the copies the file carries (at ${at}); a patch works on the definition without them, so that neither it nor a history holds them: oad pack trip.oad.json writes them again from what the references reach, and oad unpack takes the file apart to change a part; nothing was written\n`, at);
      assert.equal(readFileSync(file, 'utf8'), before);
    }
  } finally {
    done();
  }
});

test('a rewrite that leaves a copy nothing reaches, or a reference no copy answers, says so in one line and repairs nothing', async () => {
  const { dir, done } = tempDir();
  try {
    const { cwd, file } = await packedInPlace(dir);
    const drop = patchFile(cwd, [{ op: 'remove', path: '/parts/map' }, { op: 'remove', path: '/uses/definitions/map' }]);
    const r = await run(['patch', 'trip.oad.json', '--patch', drop, '--in-place'], { cwd });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /^note: the copies trip\.oad\.json carries do not match its references now: no reference reaches the carried copy com\.example\.trip-map 0\.4\.1; oad pack trip\.oad\.json --in-place writes them again from what the references reach$/m);
    assert.equal(readJson(file).included.length, 4, 'the list is not repaired');
    write(join(cwd, 'notes.oad.json'), def('com.example.notes', '1.0.0'));
    const add = patchFile(cwd, [{ op: 'add', path: '/uses/definitions/notes', value: { id: 'com.example.notes', version: '^1.0.0' } }, { op: 'add', path: '/parts/notes', value: { definition: 'notes' } }]);
    const r2 = await run(['patch', 'trip.oad.json', '--patch', add, '--in-place', '--allow-wider', '--json'], { cwd });
    assert.equal(r2.code, 0, r2.stderr + r2.stdout);
    const out = JSON.parse(r2.stdout);
    assert.deepEqual(out.staleCopies.unanswered, [{ kind: 'definition', id: 'com.example.notes', range: '^1.0.0', pointer: '/uses/definitions/notes' }]);
    const repacked = await run(['pack', 'trip.oad.json', '--in-place'], { cwd });
    assert.equal(repacked.code, 0, repacked.stderr);
    assert.match(repacked.stdout, /^Dropped com\.example\.trip-map 0\.4\.1: the file carried it, and no reference reaches it now\.$/m);
    assert.match(repacked.stdout, /^ {2}com\.example\.notes 1\.0\.0 +from notes\.oad\.json$/m);
  } finally {
    done();
  }
});

test('no command prints a carried copy whole, and diff and validate say what the file carries', async () => {
  const { dir, done } = tempDir();
  try {
    const { cwd } = await packedInPlace(dir);
    tripFolder(join(dir, 'plain'), true);
    const plain = join(dir, 'plain', 'trip', 'trip.oad.json');
    const outputs: [string, string[]][] = [
      ['validate', ['validate', 'trip.oad.json']],
      ['validate --json', ['validate', 'trip.oad.json', '--json']],
      ['explain', ['explain', 'trip.oad.json']],
      ['explain --json', ['explain', 'trip.oad.json', '--json']],
      ['manifest', ['manifest', 'trip.oad.json']],
      ['digest --json', ['digest', 'trip.oad.json', '--json']],
      ['diff', ['diff', plain, 'trip.oad.json']],
      ['diff --json', ['diff', plain, 'trip.oad.json', '--json']],
      ['diff --patch', ['diff', plain, 'trip.oad.json', '--patch']],
      ['patch printed', ['patch', 'trip.oad.json', '--patch', patchFile(cwd, [{ op: 'replace', path: '/version', value: '1.0.1' }])]],
      ['patch --json printed', ['patch', 'trip.oad.json', '--json', '--patch', patchFile(cwd, [{ op: 'replace', path: '/version', value: '1.0.1' }])]],
      ['asset list --json', ['asset', 'list', 'trip.oad.json', '--json']],
    ];
    const seen = new Map<string, string>();
    for (const [name, argv] of outputs) {
      const r = await run(argv, { cwd });
      assert.equal(r.code, 0, `${name}: ${r.stderr}`);
      const text = r.stdout + r.stderr;
      assert.ok(!text.includes(LEDGER_MARKER), `${name} prints a carried copy`);
      assertNoPictureData(text, COIN, name);
      seen.set(name, text);
    }
    assert.match(seen.get('validate')!, /^trip\.oad\.json: carried in the file: com\.example\.ledger 1\.0\.0 at \/included\/0, /m);
    assert.deepEqual(JSON.parse(seen.get('validate --json')!).files[0].carried.map((c: any) => c.pointer), ['/included/0', '/included/1', '/included/2', '/included/3']);
    assert.match(seen.get('patch printed')!, /^note: the printed definition leaves out the 4 copies the file carries in "included", which output never shows; write the result with --out or --in-place to keep them$/m);
    assert.equal(JSON.parse(seen.get('patch --json printed')!).copiesLeftOut, 4);
    // The carried and the plain form of one app: the same app, and a line on the copies alone.
    assert.match(seen.get('diff')!, /^Nothing else changed\.$/m);
    assert.match(seen.get('diff')!, new RegExp(`trip\\.oad\\.json carries copies that ${plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} does not: com\\.example\\.ledger 1\\.0\\.0, com\\.example\\.trip-map 0\\.4\\.1, com\\.example\\.trip-savings 1\\.2\\.0, design com\\.example\\.look 2\\.0\\.0\\.`));
    assert.equal(JSON.parse(seen.get('diff --patch')!.split('\nnote:')[0]!).length, 0, 'the patch from the plain to the carried form is empty');
    assert.equal(JSON.parse(seen.get('diff --json')!).carriedCopies.added.length, 4);
  } finally {
    done();
  }
});

test('a finding inside a carried copy names the copy and points into the file', async () => {
  const { dir, done } = tempDir();
  try {
    const { cwd, file } = await packedInPlace(dir);
    const doc = readJson(file);
    const ledgerCopy = doc.included.find((c: any) => c.id === 'com.example.ledger');
    ledgerCopy.state.note.initial = 5;
    write(file, doc);
    const r = await run(['validate', 'trip.oad.json'], { cwd });
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^ {2}error part\.invalid at \/uses\/definitions\/savings: included carried copy of the definition com\.example\.trip-savings@1\.2\.0 has 1 error\(s\): part\.invalid at \/uses\/definitions\/ledger$/m);
    assert.match(r.stdout, /^trip\.oad\.json: carried in the file: com\.example\.ledger 1\.0\.0 at \/included\/0, /m);
  } finally {
    done();
  }
});

test('upgrade leaves a current file alone and says what to do about a copy written for an earlier version', async () => {
  const { dir, done } = tempDir();
  try {
    const { cwd, file } = await packedInPlace(dir);
    const doc = readJson(file);
    doc.included.push({ ...def('com.example.old', '1.0.0'), oad: '0.1' });
    write(file, doc);
    const r = await run(['upgrade', 'trip.oad.json', '--dry-run'], { cwd });
    assert.equal(r.code, 0);
    assert.equal(r.stderr, 'trip.oad.json: it is already OAD 0.2, so it is left alone; it carries a copy written for an earlier version (com.example.old 1.0.0), which no tool of this version reads and upgrade does not rewrite inside a file: upgrade the part\'s own file, then write the copies again with oad pack --fresh\n');
  } finally {
    done();
  }
});

test('a history cleaned of what it never holds says whether that was picture data, carried copies or both', async () => {
  const { dir, done } = tempDir();
  try {
    const made = makeAssetEntry(COIN, { withData: true });
    assert.ok(made.ok);
    const base = def('com.example.solo', '1.0.0', { uses: { definitions: { ledger: { id: 'com.example.ledger', version: '^1.0.0' } } } });
    const cases: [string, Record<string, unknown>, string][] = [
      ['pictures', { ...base, assets: { coin: made.entry } }, 'Took the picture data out of one earlier entry of the history; the digests it records are unchanged.'],
      ['copies', { ...base, included: [ledger()] }, 'Took the carried copies out of one earlier entry of the history; the digests it records are unchanged.'],
      ['both', { ...base, assets: { coin: made.entry }, included: [ledger()] }, 'Took the picture data and the carried copies out of one earlier entry of the history; the digests it records are unchanged.'],
    ];
    for (const [name, doc, line] of cases) {
      const cwd = join(dir, name);
      write(join(cwd, 'app.oad.json'), doc);
      write(join(cwd, 'ledger.oad.json'), ledger());
      // An earlier tool recorded the whole file, cargo and all, as the first entry.
      write(join(cwd, 'app.oad.history.json'), { oadHistory: '0.2', id: 'com.example.solo', entries: [{ version: '1.0.0', at: '2026-01-01T00:00:00Z', by: { kind: 'person', id: 'ana' }, intent: 'Start', patch: [{ op: 'add', path: '', value: doc }], digest: await digest(doc) }] });
      write(join(cwd, 'rename.json'), [{ op: 'replace', path: '/meta/name', value: 'Renamed' }, { op: 'replace', path: '/version', value: '1.1.0' }]);
      const r = await run(['patch', 'app.oad.json', '--patch', 'rename.json', '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Rename'], { cwd });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('Took ')).join('\n'), line, name);
      const history = readFileSync(join(cwd, 'app.oad.history.json'), 'utf8');
      assert.doesNotMatch(history, /"included"|"data"/, name);
    }
  } finally {
    done();
  }
});
