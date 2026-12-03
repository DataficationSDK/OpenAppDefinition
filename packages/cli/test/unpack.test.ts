/**
 * `oad unpack`: taking the one file apart into a folder, all or nothing,
 * never over other content, and back again with `oad pack`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { def, ledger, tripFolder, write } from './carried-app.ts';
import { readJson, run, tempDir } from './helpers.ts';

/** Packs the trip app of `dir` into `<dir>/share/share.oad.json` and gives its path. */
async function packed(dir: string): Promise<string> {
  tripFolder(dir);
  mkdirSync(join(dir, 'share'), { recursive: true });
  const r = await run(['pack', 'trip.oad.json', '--out', '../share/share.oad.json'], { cwd: join(dir, 'trip') });
  assert.equal(r.code, 0, r.stderr);
  return join(dir, 'share', 'share.oad.json');
}

const listing = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder).sort() : []);

test('unpack into an empty folder writes the app and each copy, and pack of the result gives back the same bytes', async () => {
  const { dir, done } = tempDir();
  try {
    const file = await packed(dir);
    const r = await run(['unpack', 'share/share.oad.json', '--out', 'out'], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, [
      'Wrote out/share.oad.json: the app, without the copies it carried.',
      'Wrote out/com.example.ledger-1.0.0.oad.json: com.example.ledger 1.0.0.',
      'Wrote out/com.example.trip-map-0.4.1.oad.json: com.example.trip-map 0.4.1.',
      'Wrote out/com.example.trip-savings-1.2.0.oad.json: com.example.trip-savings 1.2.0.',
      'Wrote out/com.example.look-2.0.0.oaddesign.json: the design system com.example.look 2.0.0.',
      'oad pack out/share.oad.json --out <file> writes the one file again.',
      '',
    ].join('\n'));
    const app = readJson(join(dir, 'out', 'share.oad.json'));
    assert.equal(app.included, undefined);
    assert.equal((await run(['digest', 'out/share.oad.json'], { cwd: dir })).stdout, (await run(['digest', 'share/share.oad.json'], { cwd: dir })).stdout);
    assert.ok(readJson(join(dir, 'out', 'com.example.trip-savings-1.2.0.oad.json')).assets.coin.data.length > 0, 'a copy keeps its pictures');
    // The round trip: pack of the unpacked app gives what pack of the original gives, byte for byte.
    assert.equal((await run(['pack', 'out/share.oad.json', '--out', 'again.oad.json'], { cwd: dir })).code, 0);
    assert.equal((await run(['pack', 'share/share.oad.json', '--out', 'original.oad.json'], { cwd: dir })).code, 0);
    assert.equal(readFileSync(join(dir, 'again.oad.json'), 'utf8'), readFileSync(join(dir, 'original.oad.json'), 'utf8'));
    assert.equal(readFileSync(join(dir, 'again.oad.json'), 'utf8'), readFileSync(file, 'utf8'));
  } finally {
    done();
  }
});

test('unpack keeps an equal copy under any name, refuses one with other content, and --keep-existing keeps the folder\'s', async () => {
  const { dir, done } = tempDir();
  try {
    await packed(dir);
    const out = join(dir, 'out');
    write(join(out, 'my-ledger.oad.json'), ledger());
    const same = await run(['unpack', 'share/share.oad.json', '--out', 'out'], { cwd: dir });
    assert.equal(same.code, 0, same.stderr);
    assert.match(same.stdout, /^Kept out\/my-ledger\.oad\.json: it already holds com\.example\.ledger 1\.0\.0, the same content\.$/m);
    assert.ok(!existsSync(join(out, 'com.example.ledger-1.0.0.oad.json')));

    const other = join(dir, 'other');
    write(join(other, 'my-ledger.oad.json'), ledger('My own ledger.'));
    const refused = await run(['unpack', 'share/share.oad.json', '--out', 'other'], { cwd: dir });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /^oad: share\/share\.oad\.json: other\/my-ledger\.oad\.json already holds com\.example\.ledger 1\.0\.0 with other content \(digest sha256-\S+\) than the copy the file carries \(digest sha256-\S+\); give --keep-existing to keep the folder's and run the app with it; nothing was written$/m);
    assert.deepEqual(listing(other), ['my-ledger.oad.json'], 'all or nothing');
    const kept = await run(['unpack', 'share/share.oad.json', '--out', 'other', '--keep-existing'], { cwd: dir });
    assert.equal(kept.code, 0, kept.stderr);
    assert.match(kept.stdout, /^Kept other\/my-ledger\.oad\.json: it holds com\.example\.ledger 1\.0\.0 with other content than the copy the file carried, which was not written; the app now runs with the one in the folder\.$/m);
    assert.equal(readJson(join(other, 'my-ledger.oad.json')).meta.description, 'My own ledger.');
    assert.deepEqual(listing(other), ['com.example.look-2.0.0.oaddesign.json', 'com.example.trip-map-0.4.1.oad.json', 'com.example.trip-savings-1.2.0.oad.json', 'my-ledger.oad.json', 'share.oad.json']);

    // A file name taken by something else is refused the same way.
    const taken = join(dir, 'taken');
    write(join(taken, 'com.example.trip-savings-1.2.0.oad.json'), def('com.example.something-else', '1.0.0'));
    const name = await run(['unpack', 'share/share.oad.json', '--out', 'taken', '--keep-existing'], { cwd: dir });
    assert.equal(name.code, 1);
    assert.match(name.stderr, /taken\/com\.example\.trip-savings-1\.2\.0\.oad\.json is already in the folder and holds something else; nothing is written over it; nothing was written/);
    assert.deepEqual(listing(taken), ['com.example.trip-savings-1.2.0.oad.json']);
  } finally {
    done();
  }
});

test('unpack lists the other apps of the folder that would resolve to a copy it adds, and writes only with --yes', async () => {
  const { dir, done } = tempDir();
  try {
    await packed(dir);
    const folder = join(dir, 'folder');
    write(join(folder, 'budget.oad.json'), def('com.example.budget', '1.0.0', { uses: { definitions: { savings: { id: 'com.example.trip-savings', version: '^1.0.0' } } }, parts: { savings: { definition: 'savings' } } }));
    write(join(folder, 'older.oad.json'), def('com.example.trip-savings', '1.0.0'));
    write(join(folder, 'diary.oad.json'), def('com.example.diary', '1.0.0', { uses: { definitions: { ledger: { id: 'com.example.ledger', version: '^1.0.0' } } }, parts: { ledger: { definition: 'ledger' } } }));
    const before = listing(folder);
    const r = await run(['unpack', 'share/share.oad.json', '--out', 'folder'], { cwd: dir });
    assert.equal(r.code, 3);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, [
      'oad: taking share/share.oad.json apart into folder changes what other apps of the folder are made of:',
      '  folder/budget.oad.json: com.example.trip-savings ^1.0.0 at /uses/definitions/savings would resolve to the copy com.example.trip-savings 1.2.0, where it resolves to 1.0.0 now',
      '  folder/diary.oad.json: com.example.ledger ^1.0.0 at /uses/definitions/ledger would resolve to the copy com.example.ledger 1.0.0, where it resolves to nothing now',
      'Nothing was written. If that is what you want, run the command again with --yes.',
      '',
    ].join('\n'));
    assert.deepEqual(listing(folder), before);
    const yes = await run(['unpack', 'share/share.oad.json', '--out', 'folder', '--yes'], { cwd: dir });
    assert.equal(yes.code, 0, yes.stderr);
    assert.match(yes.stdout, /^Other apps of the folder now resolve to a copy written here \(--yes\):$/m);
    assert.ok(existsSync(join(folder, 'com.example.ledger-1.0.0.oad.json')));
    assert.equal((await run(['validate', 'folder/diary.oad.json'], { cwd: dir })).code, 0);
  } finally {
    done();
  }
});

test('unpack looks only at the files directly in the folder, as the app it writes there looks them up', async () => {
  const { dir, done } = tempDir();
  try {
    await packed(dir);
    const folder = join(dir, 'folder');
    // Below the folder: a ledger of other content, and an app that would resolve to the copy if it were read.
    write(join(folder, 'old', 'my-ledger.oad.json'), ledger('My own ledger.'));
    write(join(folder, 'old', 'diary.oad.json'), def('com.example.diary', '1.0.0', { uses: { definitions: { ledger: { id: 'com.example.ledger', version: '^1.0.0' } } }, parts: { ledger: { definition: 'ledger' } } }));
    const r = await run(['unpack', 'share/share.oad.json', '--out', 'folder'], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Wrote folder\/com\.example\.ledger-1\.0\.0\.oad\.json: com\.example\.ledger 1\.0\.0\.$/m);
    assert.doesNotMatch(r.stdout + r.stderr, /old\//);
    assert.equal(readJson(join(folder, 'old', 'my-ledger.oad.json')).meta.description, 'My own ledger.');
    // The app written there resolves to the copy written beside it, as every command and the host find it.
    const explained = await run(['explain', 'folder/share.oad.json', '--json'], { cwd: dir });
    assert.equal(explained.code, 0, explained.stderr);
    assert.doesNotMatch(explained.stdout, /My own ledger\./);
  } finally {
    done();
  }
});

test('unpack into the file\'s own folder writes the file again without its copies, with the same digest', async () => {
  const { dir, done } = tempDir();
  try {
    await packed(dir);
    const own = join(dir, 'own');
    mkdirSync(own);
    copyFileSync(join(dir, 'share', 'share.oad.json'), join(own, 'app.oad.json'));
    const digest = (await run(['digest', 'own/app.oad.json'], { cwd: dir })).stdout;
    const r = await run(['unpack', 'app.oad.json', '--out', '.'], { cwd: own });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Wrote app\.oad\.json again without the copies it carried: the same definition, with the same digest\.$/m);
    assert.equal(readJson(join(own, 'app.oad.json')).included, undefined);
    assert.equal((await run(['digest', 'own/app.oad.json'], { cwd: dir })).stdout, digest);
    assert.equal((await run(['validate', 'app.oad.json'], { cwd: own })).code, 0);
  } finally {
    done();
  }
});

test('a file that carries nothing has nothing to take apart', async () => {
  const { dir, done } = tempDir();
  try {
    tripFolder(dir);
    const r = await run(['unpack', 'trip/trip.oad.json', '--out', 'out'], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'trip/trip.oad.json carries no copies; there is nothing to take apart, and nothing was written.\n');
    assert.ok(!existsSync(join(dir, 'out')));
    assert.equal((await run(['unpack', 'trip/trip.oad.json'], { cwd: dir })).code, 2, 'the folder is required');
  } finally {
    done();
  }
});

test('a hostile file is refused or written safely: never outside the folder, never hidden, never a name of the system', async () => {
  const { dir, done } = tempDir();
  try {
    const file = await packed(dir);
    const doc = readJson(file);
    const target = join(dir, 'safe', 'inner');
    mkdirSync(target, { recursive: true });

    // An id the format does not allow fails the checks, so nothing is taken apart.
    for (const id of ['../evil.example', '.hidden.example', 'a/b.example', 'org.openappdefinition.design.default']) {
      write(join(dir, 'bad.oad.json'), { ...doc, included: [...doc.included, def(id, '1.0.0')] });
      const r = await run(['unpack', 'bad.oad.json', '--out', 'safe/inner'], { cwd: dir });
      assert.equal(r.code, 1, id);
      assert.match(r.stderr, /the file fails its checks \(\d+ errors?\), so it is not taken apart; oad validate bad\.oad\.json lists them; nothing was written/, id);
      assert.deepEqual(listing(target), [], id);
    }

    // Ids the format allows that would make an awkward name are written safely inside the folder.
    const long = `${'a'.repeat(300)}.example`;
    const extra = [def('-lead.example', '1.0.0'), def('con.example', '1.0.0'), def(long, '1.0.0'), def('com.example.twin', '1.0.0-A'), def('com.example.twin', '1.0.0-a')];
    write(join(dir, 'odd.oad.json'), { ...doc, included: [...doc.included, ...extra] });
    const before = listing(join(dir, 'safe'));
    const r = await run(['unpack', 'odd.oad.json', '--out', 'safe/inner'], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    const names = listing(target);
    assert.deepEqual(listing(join(dir, 'safe')), before, 'nothing beside the folder');
    assert.ok(names.includes('_-lead.example-1.0.0.oad.json'), names.join(' '));
    assert.ok(names.includes('_con.example-1.0.0.oad.json'), names.join(' '));
    assert.ok(names.includes('com.example.twin-1.0.0-A.oad.json'), names.join(' '));
    assert.ok(names.includes('com.example.twin-1.0.0-a-2.oad.json'), names.join(' '));
    const cut = names.find((n) => n.startsWith('aaaa'));
    assert.ok(cut !== undefined && cut.length === 100 + '.oad.json'.length, cut);
    assert.ok(names.every((n) => !n.startsWith('.') && !n.includes('/')));
    assert.equal(names.length, 1 + 4 + extra.length);
  } finally {
    done();
  }
});

/** Every file below `folder` with its text, to show that a refused step wrote nothing. */
function snapshot(folder: string): Record<string, string> {
  return Object.fromEntries(listing(folder).map((name) => [name, readFileSync(join(folder, name), 'utf8')]));
}

/** The carried copy of `id` in a packed file. */
function copyIn(doc: any, id: string): any {
  return structuredClone(doc.included.find((c: any) => c.id === id));
}

test('a file of the folder with the copy\'s digest is the same content only when it holds every picture of the copy and carries no copies of its own', async () => {
  const { dir, done } = tempDir();
  try {
    const doc = readJson(await packed(dir));
    const savings = copyIn(doc, 'com.example.trip-savings');
    const ledgerCopy = copyIn(doc, 'com.example.ledger');

    // The same digest, every picture, no copies: kept, as before.
    write(join(dir, 'same', 'savings.oad.json'), savings);
    write(join(dir, 'same', 'ledger.oad.json'), ledgerCopy);
    const same = await run(['unpack', 'share/share.oad.json', '--out', 'same'], { cwd: dir });
    assert.equal(same.code, 0, same.stderr);
    assert.match(same.stdout, /^Kept same\/savings\.oad\.json: it already holds com\.example\.trip-savings 1\.2\.0, the same content\.$/m);
    assert.match(same.stdout, /^Kept same\/ledger\.oad\.json: it already holds com\.example\.ledger 1\.0\.0, the same content\.$/m);
    assert.doesNotMatch(same.stdout, /^note:/m);

    // The same digest without the bytes of the picture coin.
    const bare = structuredClone(savings);
    delete bare.assets.coin.data;
    write(join(dir, 'bare', 'savings.oad.json'), bare);
    write(join(dir, 'bare', 'ledger.oad.json'), ledgerCopy);
    assert.equal((await run(['digest', 'bare/savings.oad.json'], { cwd: dir })).stdout, (await run(['digest', 'same/savings.oad.json'], { cwd: dir })).stdout);
    const bareBefore = snapshot(join(dir, 'bare'));
    const refused = await run(['unpack', 'share/share.oad.json', '--out', 'bare'], { cwd: dir });
    assert.equal(refused.code, 1);
    assert.equal(refused.stderr, 'oad: share/share.oad.json: bare/savings.oad.json already holds com.example.trip-savings 1.2.0 with the same digest as the copy the file carries, but without the picture of the asset coin, which the copy holds; give --keep-existing to keep the folder\'s and run the app with it; nothing was written\n');
    assert.deepEqual(snapshot(join(dir, 'bare')), bareBefore, 'nothing written');
    const refusedJson = JSON.parse((await run(['unpack', 'share/share.oad.json', '--out', 'bare', '--json'], { cwd: dir })).stdout);
    assert.deepEqual(refusedJson.problems[0].differs, { missingPictures: ['coin'] });
    assert.equal(refusedJson.problems[0].path, 'bare/savings.oad.json');
    assert.deepEqual(snapshot(join(dir, 'bare')), bareBefore, 'nothing written');
    const keptBare = await run(['unpack', 'share/share.oad.json', '--out', 'bare', '--keep-existing'], { cwd: dir });
    assert.equal(keptBare.code, 0, keptBare.stderr);
    assert.match(keptBare.stdout, /^Kept bare\/savings\.oad\.json: it holds com\.example\.trip-savings 1\.2\.0 with the same digest as the copy the file carried, which was not written; the app now runs with the one in the folder, which is without the picture of the asset coin\.$/m);
    assert.doesNotMatch(keptBare.stdout, /^note:/m, 'the kept line says what the app runs with, once');
    assert.equal(readJson(join(dir, 'bare', 'savings.oad.json')).assets.coin.data, undefined);

    // The same digest and every picture, carrying copies of its own.
    write(join(dir, 'nested', 'savings.oad.json'), { ...savings, included: [ledgerCopy] });
    const nestedBefore = snapshot(join(dir, 'nested'));
    const nested = await run(['unpack', 'share/share.oad.json', '--out', 'nested'], { cwd: dir });
    assert.equal(nested.code, 1);
    assert.equal(nested.stderr, 'oad: share/share.oad.json: nested/savings.oad.json already holds com.example.trip-savings 1.2.0 with the same digest as the copy the file carries, but it carries copies of its own and answers its references from them, not from the copies the file carries; give --keep-existing to keep the folder\'s and run the app with it; nothing was written\n');
    assert.deepEqual(snapshot(join(dir, 'nested')), nestedBefore, 'nothing written');
    const keptNested = await run(['unpack', 'share/share.oad.json', '--out', 'nested', '--keep-existing', '--json'], { cwd: dir });
    assert.equal(keptNested.code, 0, keptNested.stderr);
    const keptEntry = JSON.parse(keptNested.stdout).kept.find((k: any) => k.id === 'com.example.trip-savings');
    assert.deepEqual(keptEntry, { path: 'nested/savings.oad.json', kind: 'definition', id: 'com.example.trip-savings', version: '1.2.0', action: 'keepOther', differs: { carriesCopies: true } });
    const again = await run(['unpack', 'share/share.oad.json', '--out', 'nested', '--keep-existing'], { cwd: dir });
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /^Kept nested\/savings\.oad\.json: it holds com\.example\.trip-savings 1\.2\.0 with the same digest as the copy the file carried, which was not written; the app now runs with the one in the folder, which answers its references from the copies it carries\.$/m);
    assert.doesNotMatch(again.stdout, /^note:/m);
  } finally {
    done();
  }
});

test('unpack says when a reference of the app, or of a part, resolves to a higher version the folder holds rather than the copy the file carried', async () => {
  const { dir, done } = tempDir();
  try {
    await packed(dir);
    // The folder already holds a higher version of the part the app uses.
    write(join(dir, 'up', 'savings-1.3.0.oad.json'), def('com.example.trip-savings', '1.3.0'));
    const up = await run(['unpack', 'share/share.oad.json', '--out', 'up'], { cwd: dir });
    assert.equal(up.code, 0, up.stderr);
    assert.match(up.stdout, /^Wrote up\/com\.example\.trip-savings-1\.2\.0\.oad\.json: com\.example\.trip-savings 1\.2\.0\.$/m, 'the copy is still written');
    assert.deepEqual(up.stdout.split('\n').filter((l) => l.startsWith('note:')), [
      'note: the reference to com.example.trip-savings ^1.0.0 at /uses/definitions/savings of the app now resolves to 1.3.0 in up/savings-1.3.0.oad.json, a higher version that fits, not to the copy 1.2.0 the file carried, so the app runs with that one',
    ]);
    // The note is true: the one file written again carries 1.3.0.
    const repacked = JSON.parse((await run(['pack', 'up/share.oad.json', '--dry-run', '--json'], { cwd: dir })).stdout);
    assert.deepEqual(repacked.carried.filter((c: any) => c.id === 'com.example.trip-savings').map((c: any) => c.version), ['1.3.0']);

    // The folder already holds a higher version of a part of a part.
    write(join(dir, 'deep', 'ledger.oad.json'), { ...ledger(), version: '1.1.0' });
    const deep = await run(['unpack', 'share/share.oad.json', '--out', 'deep'], { cwd: dir });
    assert.equal(deep.code, 0, deep.stderr);
    assert.deepEqual(deep.stdout.split('\n').filter((l) => l.startsWith('note:')), [
      'note: the reference to com.example.ledger ^1.0.0 at /uses/definitions/ledger of com.example.trip-savings 1.2.0 now resolves to 1.1.0 in deep/ledger.oad.json, a higher version that fits, not to the copy 1.0.0 the file carried, so the app runs with that one',
    ]);
    const deepJson = JSON.parse((await run(['unpack', 'share/share.oad.json', '--out', 'deep', '--json'], { cwd: dir })).stdout);
    assert.equal(deepJson.resolvesElsewhere.length, 1);
    const { resolvesTo, ...reference } = deepJson.resolvesElsewhere[0];
    assert.deepEqual(reference, { kind: 'definition', id: 'com.example.ledger', range: '^1.0.0', pointer: '/uses/definitions/ledger', in: { id: 'com.example.trip-savings', version: '1.2.0' }, carried: '1.0.0' });
    assert.equal(resolvesTo.version, '1.1.0');
    assert.equal(resolvesTo.path, 'deep/ledger.oad.json');
    assert.match(resolvesTo.digest, /^sha256-/);
    const repackedDeep = JSON.parse((await run(['pack', 'deep/share.oad.json', '--dry-run', '--json'], { cwd: dir })).stdout);
    assert.deepEqual(repackedDeep.carried.filter((c: any) => c.id === 'com.example.ledger').map((c: any) => c.version), ['1.1.0']);
  } finally {
    done();
  }
});

test('a carried copy whose id names a document of the format itself is refused by the checks, in the words it had', async () => {
  const { dir, done } = tempDir();
  try {
    const doc = readJson(await packed(dir));
    write(join(dir, 'own-look.oad.json'), { ...doc, included: [...doc.included, def('org.openappdefinition.design.default', '1.0.0')] });
    const r = await run(['unpack', 'own-look.oad.json', '--out', 'out'], { cwd: dir });
    assert.equal(r.code, 1);
    assert.equal(r.stderr, 'oad: own-look.oad.json: the file fails its checks (2 errors), so it is not taken apart; oad validate own-look.oad.json lists them; nothing was written\n');
    assert.ok(!existsSync(join(dir, 'out')));
    assert.match((await run(['validate', 'own-look.oad.json'], { cwd: dir })).stdout, /included\.reserved/);
  } finally {
    done();
  }
});
