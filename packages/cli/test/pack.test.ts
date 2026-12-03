/**
 * `oad pack` and `--max-included`: the one file that holds an app and copies
 * of what it includes, and the setting that bounds how much one app includes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeBase64 } from '@openappdefinition/core';
import { COIN, CORE, def, ledger, textView, tripFolder, write } from './carried-app.ts';
import { readJson, repo, run, tempDir } from './helpers.ts';
import type { RunResult } from './helpers.ts';

/** Waits for a condition the host meets in its own time; the limit only stops a hang. */
async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 6000 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(condition(), `timed out waiting for ${what}`);
}

/** Runs `oad run` on the real host until its first lines are printed, then interrupts it. */
async function runUntilStarted(argv: string[], cwd: string): Promise<RunResult> {
  let listener: ((signal: string) => void) | undefined;
  let seen: RunResult = { code: -1, stdout: '', stderr: '' };
  let done = false;
  const pending = run(argv, {
    cwd,
    onSignal: (l) => {
      listener = l;
      return () => {};
    },
    onWrite: (r) => {
      seen = r;
    },
  }).then((r) => {
    done = true;
    return r;
  });
  await waitFor(() => done || seen.stdout.includes('Press Ctrl+C to stop.\n'), 'the app to start');
  if (!done) listener!('SIGINT');
  return pending;
}

const ids = (doc: any): string[] => (doc.included as any[]).map((c) => `${c.oadDesign !== undefined ? 'design ' : ''}${c.id} ${c.version}`);

test('pack writes the app with a copy of each part, each part of a part and the design system, and the file opens alone', async () => {
  const { dir, done } = tempDir();
  try {
    const app = tripFolder(dir);
    const before = readFileSync(app, 'utf8');
    mkdirSync(join(dir, 'share'));
    const r = await run(['pack', 'trip.oad.json', '--out', '../share/trip-to-share.oad.json'], { cwd: join(dir, 'trip') });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, [
      'Wrote ../share/trip-to-share.oad.json: the app, the 3 apps it includes and 1 design system.',
      '  com.example.ledger 1.0.0        from ledger.oad.json',
      '  com.example.trip-map 0.4.1      from ../shared/map.oad.json',
      '  com.example.trip-savings 1.2.0  from savings.oad.json',
      '  design com.example.look 2.0.0   from look.oaddesign.json',
      `The file opens alone; its digest is the app's (${(await run(['digest', app])).stdout.trim()}).`,
      '',
    ].join('\n'));
    assert.equal(readFileSync(app, 'utf8'), before, 'the source is as it was');
    const packed = join(dir, 'share', 'trip-to-share.oad.json');
    const doc = readJson(packed);
    // The format's own documents are never carried: the map names the default design system, which is left out.
    assert.deepEqual(ids(doc), ['com.example.ledger 1.0.0', 'com.example.trip-map 0.4.1', 'com.example.trip-savings 1.2.0', 'design com.example.look 2.0.0']);
    assert.ok(!(doc.included as any[]).some((c) => String(c.id).startsWith('org.openappdefinition.')));
    assert.equal(Object.keys(doc).at(-1), 'included', 'the copies are the last member');
    const savings = (doc.included as any[]).find((c) => c.id === 'com.example.trip-savings');
    assert.equal(savings.assets.coin.data, encodeBase64(COIN), 'a carried part keeps the picture its own file carries');
    assert.equal(Object.keys(savings).at(-1), 'assets');

    // The file alone, in an empty folder.
    const alone = join(dir, 'alone');
    mkdirSync(alone);
    copyFileSync(packed, join(alone, 'trip.oad.json'));
    const v = await run(['validate', 'trip.oad.json'], { cwd: alone });
    assert.equal(v.code, 0, v.stdout);
    assert.doesNotMatch(v.stdout, /definitionNotFound/);
    assert.match(v.stdout, /^trip\.oad\.json: carried in the file: com\.example\.ledger 1\.0\.0 at \/included\/0, com\.example\.trip-map 0\.4\.1 at \/included\/1, com\.example\.trip-savings 1\.2\.0 at \/included\/2, design com\.example\.look 2\.0\.0 at \/included\/3$/m);
    assert.equal((await run(['digest', 'trip.oad.json', '--verify', (await run(['digest', app])).stdout.trim()], { cwd: alone })).code, 0, 'the app\'s digest');
    const look = await run(['look', 'trip.oad.json'], { cwd: alone });
    assert.equal(look.code, 0, look.stderr + look.stdout);
    assert.match(look.stdout, /checks: passed/);
    const explained = await run(['explain', 'trip.oad.json'], { cwd: alone });
    assert.equal(explained.code, 0, explained.stderr);
    assert.match(explained.stdout, /Carried in the file: /);
    const started = await runUntilStarted(['run', 'trip.oad.json', '--data', join(dir, 'data')], alone);
    assert.equal(started.code, 0, started.stderr);
    assert.match(started.stdout, /Press Ctrl\+C to stop\./);

    // Writing twice gives the same bytes.
    const again = await run(['pack', 'trip.oad.json', '--out', '../share/again.oad.json'], { cwd: join(dir, 'trip') });
    assert.equal(again.code, 0, again.stderr);
    assert.equal(readFileSync(join(dir, 'share', 'again.oad.json'), 'utf8'), readFileSync(packed, 'utf8'));
  } finally {
    done();
  }
});

test('pack never writes over its source unless --in-place names it, and then says what that means', async () => {
  const { dir, done } = tempDir();
  try {
    const app = tripFolder(dir);
    const before = readFileSync(app, 'utf8');
    const cwd = join(dir, 'trip');
    const bare = await run(['pack', 'trip.oad.json'], { cwd });
    assert.equal(bare.code, 2);
    assert.match(bare.stderr, /give --out <file> for the file that holds the app and copies of what it includes \(--in-place writes it over trip\.oad\.json itself/);
    for (const out of ['trip.oad.json', './trip.oad.json', '../trip/trip.oad.json']) {
      const r = await run(['pack', 'trip.oad.json', '--out', out], { cwd });
      assert.equal(r.code, 2, out);
      assert.match(r.stderr, /--out names trip\.oad\.json itself; .* writing over the source is asked for with --in-place/, out);
    }
    const dry = await run(['pack', 'trip.oad.json', '--dry-run'], { cwd });
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stdout, /^Dry run: nothing was written\. The file would hold the app, the 3 apps it includes and 1 design system\.$/m);
    assert.equal(readFileSync(app, 'utf8'), before, 'the source is as it was');
    const r = await run(['pack', 'trip.oad.json', '--in-place'], { cwd });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^trip\.oad\.json now answers its references from the copies it carries, so an edit of a part's own file changes nothing in it until it is packed again; oad unpack takes the copies out again\.$/m);
    assert.equal(ids(readJson(app)).length, 4);
  } finally {
    done();
  }
});

test('an app that includes nothing is written as it is, and the line says so', async () => {
  const { dir, done } = tempDir();
  try {
    const app = join(dir, 'alone.oad.json');
    write(app, def('com.example.alone', '1.0.0', { uses: { catalogs: CORE }, surfaces: textView('Alone') }));
    const r = await run(['pack', 'alone.oad.json', '--out', 'out.oad.json'], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Wrote out\.oad\.json: the app; it includes nothing, so nothing is carried\.$/m);
    assert.match(r.stdout, /^Its digest is the app's \(sha256-/m);
    assert.equal(readFileSync(join(dir, 'out.oad.json'), 'utf8'), readFileSync(app, 'utf8'));
  } finally {
    done();
  }
});

test('pack refuses a reference that does not resolve, naming it and where it is written, and writes nothing', async () => {
  const { dir, done } = tempDir();
  try {
    tripFolder(dir);
    const cwd = join(dir, 'trip');
    writeFileSync(join(cwd, 'ledger.oad.json'), '{}\n');
    const r = await run(['pack', 'trip.oad.json', '--out', 'out.oad.json'], { cwd });
    assert.equal(r.code, 1);
    assert.equal(r.stderr.split('\n').filter((l) => l.startsWith('oad: ')).join('\n'), 'oad: trip.oad.json: definition com.example.ledger ^1.0.0, named at /uses/definitions/ledger of com.example.trip-savings 1.2.0, was not found; none of the folders searched holds it, and --registry <dir> adds a folder to search; nothing was written');
    assert.ok(!existsSync(join(cwd, 'out.oad.json')));
    const json = await run(['pack', 'trip.oad.json', '--out', 'out.oad.json', '--json'], { cwd });
    assert.equal(json.code, 1);
    assert.equal(JSON.parse(json.stdout).problems[0].code, 'carry.notFound');
  } finally {
    done();
  }
});

test('pack refuses two different documents that claim one id and version, naming both and where each came from', async () => {
  const { dir, done } = tempDir();
  try {
    const cwd = join(dir, 'app');
    // The app carries one ledger 1.0.0; the part it finds in the folder reaches another one there.
    write(join(cwd, 'app.oad.json'), {
      ...def('com.example.app', '1.0.0', {
        uses: { catalogs: CORE, definitions: { ledger: { id: 'com.example.ledger', version: '^1.0.0' }, savings: { id: 'com.example.savings', version: '^1.0.0' } } },
        parts: { ledger: { definition: 'ledger' }, savings: { definition: 'savings' } },
        surfaces: textView('App'),
      }),
      included: [ledger('The carried ledger.')],
    });
    write(join(cwd, 'savings.oad.json'), def('com.example.savings', '1.0.0', { uses: { definitions: { ledger: { id: 'com.example.ledger', version: '^1.0.0' } } }, parts: { ledger: { definition: 'ledger' } } }));
    write(join(cwd, 'ledger.oad.json'), ledger('The ledger of the folder.'));
    const r = await run(['pack', 'app.oad.json', '--out', 'out.oad.json'], { cwd });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^oad: app\.oad\.json: two different documents claim to be the definition com\.example\.ledger 1\.0\.0: one, with digest sha256-\S+, is reached at \/uses\/definitions\/ledger of com\.example\.app 1\.0\.0, the other, with digest sha256-\S+, at \/uses\/definitions\/ledger of com\.example\.savings 1\.0\.0; .* \(the first already carried in the file, the other from ledger\.oad\.json\); nothing was written$/m);
    assert.ok(!existsSync(join(cwd, 'out.oad.json')));
  } finally {
    done();
  }
});

test('--max-included: accepted and refused values, and an app with 3 parts under 2 is refused by pack and run with the number in force', async () => {
  const { dir, done } = tempDir();
  try {
    tripFolder(dir);
    const cwd = join(dir, 'trip');
    for (const bad of ['abc', '1025', '1.5', '-1', '99999', ' 3']) {
      const r = await run(['pack', 'trip.oad.json', '--dry-run', `--max-included=${bad}`], { cwd });
      assert.equal(r.code, 2, bad);
      assert.match(r.stderr, /--max-included must be a whole number from 0 to 1024/, bad);
      const h = await run(['approve', 'trip.oad.json', `--max-included=${bad}`], { cwd });
      assert.equal(h.code, 2, bad);
      assert.match(h.stderr, /--max-included must be a whole number from 0 to 1024/, bad);
    }
    for (const good of ['0', '1024', '3']) {
      const r = await run(['pack', 'trip.oad.json', '--dry-run', '--max-included', good], { cwd });
      assert.equal(r.code, good === '0' ? 1 : 0, `${good}: ${r.stderr}`);
    }
    const refused = await run(['pack', 'trip.oad.json', '--out', 'out.oad.json', '--max-included', '2'], { cwd });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^oad: trip\.oad\.json: the app includes more than 2 definitions in all, counting the parts of its parts once each, and 2 is the most in force \(the setting maxIncluded\); raise the setting to include more; --max-included <n> raises it; nothing was written$/m);

    // The file that carries the 3 apps, loaded by the host under the setting.
    mkdirSync(join(dir, 'alone'));
    const packed = await run(['pack', 'trip.oad.json', '--out', '../alone/trip.oad.json', '--max-included', '3'], { cwd });
    assert.equal(packed.code, 0, packed.stderr);
    const alone = join(dir, 'alone');
    const ran = await run(['run', 'trip.oad.json', '--data', join(dir, 'data'), '--max-included', '2'], { cwd: alone });
    assert.equal(ran.code, 1);
    assert.match(ran.stderr, /carries 3 apps in included, 1 more than the 2 this host takes \(the setting maxIncluded is 2, and --max-included raises it\)/);
    const started = await runUntilStarted(['run', 'trip.oad.json', '--data', join(dir, 'data'), '--max-included', '3'], alone);
    assert.equal(started.code, 0, started.stderr);
    const approve = await run(['approve', 'trip.oad.json', '--data', join(dir, 'data2'), '--approve-all', '--max-included', '2'], { cwd: alone });
    assert.equal(approve.code, 1);
    assert.match(approve.stderr, /the setting maxIncluded is 2, and --max-included raises it/);
  } finally {
    done();
  }
});

test('the line after pack names the file as a person writes it: a path with .. is said normalized, and a relative path stays relative', async () => {
  const { dir, done } = tempDir();
  try {
    tripFolder(dir);
    mkdirSync(join(dir, 'share'));
    const r = await run(['pack', 'trip.oad.json', '--out', '../trip/../share/./one.oad.json'], { cwd: join(dir, 'trip') });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split('\n')[0], 'Wrote ../share/one.oad.json: the app, the 3 apps it includes and 1 design system.');
    assert.ok(existsSync(join(dir, 'share', 'one.oad.json')));
    // An absolute path stays absolute; the --json answer keeps the path as it was given.
    const absolute = join(dir, 'share', 'x', '..', 'two.oad.json');
    const a = await run(['pack', 'trip.oad.json', '--out', absolute], { cwd: join(dir, 'trip') });
    assert.equal(a.stdout.split('\n')[0], `Wrote ${join(dir, 'share', 'two.oad.json')}: the app, the 3 apps it includes and 1 design system.`);
    const j = await run(['pack', 'trip.oad.json', '--out', '../trip/../share/three.oad.json', '--json'], { cwd: join(dir, 'trip') });
    assert.equal(JSON.parse(j.stdout).out, '../trip/../share/three.oad.json');
  } finally {
    done();
  }
});

test('--max-included reaches the host loader, also for a version started by --watch', async () => {
  const seen: unknown[] = [];
  const fake = async () => ({
    runApp: async (options: any) => {
      seen.push(options.maxIncluded);
      throw Object.assign(new Error('stop here'), { name: 'HostError', code: 'host.definition' });
    },
    serveAgentStdio: async (options: any) => {
      seen.push(options.maxIncluded);
      throw Object.assign(new Error('stop here'), { name: 'HostError', code: 'host.definition' });
    },
    approveInTerminal: async (options: any) => {
      seen.push(options.maxIncluded);
      throw Object.assign(new Error('stop here'), { name: 'HostError', code: 'host.definition' });
    },
  });
  for (const command of ['run', 'serve-mcp', 'approve']) await run([command, 'app.oad.json', '--max-included', '7'], { host: fake });
  await run(['run', 'app.oad.json'], { host: fake });
  assert.deepEqual(seen, [7, 7, 7, undefined]);
  const { watchStart } = await import('../src/commands/host.ts');
  assert.equal(watchStart({ definition: 'app.oad.json', maxIncluded: 5 }, undefined).maxIncluded, 5);
});

test('packing a file that already carries copies keeps them over the folder, says so, drops what nothing reaches, and --fresh takes the folder', async () => {
  const { dir, done } = tempDir();
  try {
    tripFolder(dir);
    const cwd = join(dir, 'trip');
    assert.equal((await run(['pack', 'trip.oad.json', '--out', 'share.oad.json'], { cwd })).code, 0);
    // A copy nothing reaches, and a ledger of the folder edited since.
    const share = readJson(join(cwd, 'share.oad.json'));
    share.included.push(def('com.example.unused', '1.0.0'));
    write(join(cwd, 'share.oad.json'), share);
    write(join(cwd, 'ledger.oad.json'), ledger('The ledger, edited since.'));
    const r = await run(['pack', 'share.oad.json', '--out', 'out.oad.json'], { cwd });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^ {2}com\.example\.ledger 1\.0\.0 +already carried in the file$/m);
    assert.match(r.stdout, /^Dropped com\.example\.unused 1\.0\.0: the file carried it, and no reference reaches it now\.$/m);
    assert.match(r.stdout, /^note: the copy of com\.example\.ledger 1\.0\.0 the file already carried is kept, and ledger\.oad\.json holds com\.example\.ledger 1\.0\.0 with other content; oad pack share\.oad\.json --fresh takes what the folders hold instead$/m);
    const kept = readJson(join(cwd, 'out.oad.json')).included.find((c: any) => c.id === 'com.example.ledger');
    assert.equal(kept.meta.description, 'The ledger.');
    // A higher version in the folder that fits the reference is named too.
    write(join(cwd, 'ledger-1.1.oad.json'), { ...ledger(), version: '1.1.0' });
    const higher = await run(['pack', 'share.oad.json', '--dry-run'], { cwd });
    assert.match(higher.stdout, /the copy of com\.example\.ledger 1\.0\.0 the file already carried is kept, and ledger-1\.1\.oad\.json holds com\.example\.ledger 1\.1\.0, a higher version that fits \^1\.0\.0;/);
    const fresh = await run(['pack', 'share.oad.json', '--out', 'fresh.oad.json', '--fresh'], { cwd });
    assert.equal(fresh.code, 0, fresh.stderr);
    assert.match(fresh.stdout, /^ {2}com\.example\.ledger 1\.1\.0 +from ledger-1\.1\.oad\.json$/m);

    // --fresh in a folder that cannot answer: the refusal says the file carried a copy.
    const alone = join(dir, 'alone');
    mkdirSync(alone);
    copyFileSync(join(cwd, 'share.oad.json'), join(alone, 'share.oad.json'));
    const lonely = await run(['pack', 'share.oad.json', '--out', 'out.oad.json', '--fresh'], { cwd: alone });
    assert.equal(lonely.code, 1);
    assert.match(lonely.stderr, /definition com\.example\.trip-savings \^1\.0\.0, named at \/uses\/definitions\/savings of com\.example\.trip 1\.0\.0, was not found; the file carried a copy of it, which --fresh leaves aside; nothing was written/);
    const kept2 = await run(['pack', 'share.oad.json', '--out', 'out.oad.json'], { cwd: alone });
    assert.equal(kept2.code, 0, kept2.stderr);
    assert.match(kept2.stdout, /^ {2}com\.example\.trip-savings 1\.2\.0 +already carried in the file$/m);
  } finally {
    done();
  }
});

test('pack names the catalogs a host needs, since no file carries one, and a design system it could not find', async () => {
  const { dir, done } = tempDir();
  try {
    write(join(dir, 'app.oad.json'), def('com.example.app', '1.0.0', {
      uses: { catalogs: { ...CORE, finance: { id: 'com.example.finance', version: '^1.0.0' } }, definitions: { ledger: { id: 'com.example.ledger', version: '^1.0.0' } }, design: { id: 'com.example.missing-look', version: '^1.0.0' } },
      parts: { ledger: { definition: 'ledger' } },
      surfaces: textView('App'),
    }));
    write(join(dir, 'ledger.oad.json'), ledger());
    const r = await run(['pack', 'app.oad.json', '--out', 'out.oad.json', '--registry', join(repo, 'examples', 'catalogs')], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^note: the design system com\.example\.missing-look \^1\.0\.0, named at \/uses\/design, was not found, so it is not carried; a host that does not have it draws the app in its default look$/m);
    assert.match(r.stdout, /^The file opens alone where the host has the catalog it uses, which no file carries \(com\.example\.finance\); its digest is the app's \(sha256-/m);
    const json = JSON.parse((await run(['pack', 'app.oad.json', '--dry-run', '--json', '--registry', join(repo, 'examples', 'catalogs')], { cwd: dir })).stdout);
    assert.deepEqual(json.catalogs, ['com.example.finance']);
    assert.equal(json.designsNotFound[0].id, 'com.example.missing-look');
  } finally {
    done();
  }
});
