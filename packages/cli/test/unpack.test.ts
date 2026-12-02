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
