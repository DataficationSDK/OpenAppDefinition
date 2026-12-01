/**
 * The commands that read a file keep picture data out of everything they
 * print, and the commands that rewrite a file (patch, undo, upgrade) keep
 * its pictures while no output and no history ever holds their data.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_BYTES, digest, encodeBase64, replayHistory } from '@openappdefinition/core';
import { readJson, run, tempDir, writeJson } from './helpers.ts';
import { assertNoPictureData, entryFor, gif, pictureApp, png, pngOfLength, writeApp } from './pictures-app.ts';

type Def = Record<string, any>;

/** A picture near the largest every host accepts. */
const LARGE = pngOfLength(FLOOR_ASSET_BYTES - 64, 40, 30);

function folder(): { dir: string; at: (name: string) => string; oad: (...argv: string[]) => ReturnType<typeof run>; done: () => void } {
  const t = tempDir();
  return { dir: t.dir, at: (name) => join(t.dir, name), oad: (...argv) => run(argv, { cwd: t.dir }), done: t.done };
}

test('the check for picture data in output finds any piece of 40 characters or more, wherever it starts', () => {
  const data = encodeBase64(png(30, 30, [7, 99, 201]));
  for (const at of [0, 1, 17, 333, data.length - 41]) {
    assert.throws(() => assertNoPictureData(`before ${data.slice(at, at + 41)} after`, png(30, 30, [7, 99, 201])), /holds/, String(at));
  }
  assertNoPictureData(`a digest: ${entryFor(LARGE, false).digest}`, LARGE);
});

test('validate, explain, manifest, diff, digest, catalog and asset list never print picture data, in any format, also for a file whose data is wrong', async () => {
  const f = folder();
  try {
    writeApp(f.at('with.oad.json'), pictureApp({ hero: { ...entryFor(LARGE), credit: 'Made for the tests.' } }));
    writeApp(f.at('without.oad.json'), pictureApp({ hero: entryFor(LARGE, false) }));
    // The same picture with one character of its base64 changed, and with a size its header does not give.
    const good = entryFor(LARGE);
    const broken = { ...good, data: `${good.data.slice(0, 5000)}!${good.data.slice(5001)}` };
    writeApp(f.at('broken.oad.json'), pictureApp({ hero: broken }));
    writeApp(f.at('misfit.oad.json'), pictureApp({ hero: { ...good, width: 41 } }));
    const runs: string[][] = [];
    for (const file of ['with.oad.json', 'broken.oad.json', 'misfit.oad.json']) {
      runs.push(
        ['validate', file], ['validate', '--json', file], ['validate', '--strict', file],
        ['explain', file], ['explain', '--format', 'markdown', file], ['explain', '--json', file], ['explain', '--steps', '--pointers', file],
        ['manifest', file],
        ['diff', file, 'without.oad.json'], ['diff', '--json', file, 'without.oad.json'], ['diff', '--format', 'markdown', '--pointers', 'without.oad.json', file], ['diff', '--patch', 'without.oad.json', file], ['diff', '--patch', file, 'without.oad.json'],
        ['digest', file], ['digest', '--json', file], ['digest', '--verify', 'sha256-AAAA', file],
        ['catalog', file],
        ['asset', 'list', file], ['asset', 'list', '--json', file],
      );
    }
    for (const argv of runs) {
      const r = await f.oad(...argv);
      assert.ok(r.code === 0 || r.code === 1, `${argv.join(' ')}: ${r.code} ${r.stderr}`);
      assertNoPictureData(r.stdout + r.stderr, LARGE, argv.join(' '));
    }
    const v = await f.oad('validate', 'broken.oad.json');
    assert.match(v.stdout, /error asset\.dataInvalid at \/assets\/hero\/data: /);
    const m = await f.oad('validate', 'misfit.oad.json');
    assert.match(m.stdout, /error asset\.sizeMismatch at \/assets\/hero\/width: /);
  } finally {
    f.done();
  }
});

test('digest gives one digest for a file with its pictures and without them', async () => {
  const f = folder();
  try {
    writeApp(f.at('with.oad.json'), pictureApp({ hero: entryFor(LARGE) }));
    writeApp(f.at('without.oad.json'), pictureApp({ hero: entryFor(LARGE, false) }));
    const a = await f.oad('digest', 'with.oad.json');
    const b = await f.oad('digest', 'without.oad.json');
    assert.equal(a.code, 0);
    assert.equal(a.stdout, b.stdout);
    const verify = await f.oad('digest', 'with.oad.json', '--verify', b.stdout.trim());
    assert.equal(verify.code, 0, verify.stderr);
  } finally {
    f.done();
  }
});

test('diff says in a line when two files differ only in whether a picture is inside, and says when the picture under a name is another', async () => {
  const f = folder();
  try {
    writeApp(f.at('with.oad.json'), pictureApp({ hero: entryFor(LARGE) }));
    writeApp(f.at('without.oad.json'), pictureApp({ hero: entryFor(LARGE, false) }));
    writeApp(f.at('other.oad.json'), pictureApp({ hero: entryFor(gif(9, 9)) }));
    const d = await f.oad('diff', 'with.oad.json', 'without.oad.json');
    assert.equal(d.code, 0, d.stderr);
    assert.match(d.stdout, /There are no other changes\./);
    assert.match(d.stdout, /\nThe picture hero is carried in with\.oad\.json and left out of without\.oad\.json; it is the same picture in both \(the same digest\), so only where its bytes are kept differs\.\n$/);
    const back = await f.oad('diff', 'without.oad.json', 'with.oad.json');
    assert.match(back.stdout, /The picture hero is carried in with\.oad\.json and left out of without\.oad\.json;/);
    const j = JSON.parse((await f.oad('diff', '--json', 'with.oad.json', 'without.oad.json')).stdout);
    assert.deepEqual(j.pictureData, { onlyBefore: ['hero'], onlyAfter: [] });
    const p = await f.oad('diff', '--patch', 'with.oad.json', 'without.oad.json');
    assert.deepEqual(JSON.parse(p.stdout), [], 'the patch between them is empty: they are one definition');
    assert.match(p.stderr, /^note: The picture hero is carried in with\.oad\.json and left out of without\.oad\.json;/);
    const other = await f.oad('diff', 'with.oad.json', 'other.oad.json');
    assert.match(other.stdout, /The picture hero was replaced: it is now a GIF picture of 9 by 9 pixels/);
    assert.doesNotMatch(other.stdout, /carried in/);
    const otherPatch = JSON.parse((await f.oad('diff', '--patch', 'with.oad.json', 'other.oad.json')).stdout);
    assert.ok(otherPatch.length > 0 && otherPatch.every((op: Def) => !op.path.endsWith('/data') && JSON.stringify(op).length < 2000), 'the patch names the new digest, never the data');
  } finally {
    f.done();
  }
});

/** An app that shows `logo` and also carries `hero`, both with their pictures. */
function twoPictures(extra: Def = {}): Def {
  return pictureApp({ hero: entryFor(LARGE), logo: entryFor(png(16, 16)), ...extra }, 'logo');
}

test('patch keeps the pictures of the file, prints and records none of their data, and leaves the history verifying', async () => {
  const f = folder();
  try {
    writeApp(f.at('app.oad.json'), twoPictures());
    writeJson(f.at('rename.json'), [{ op: 'replace', path: '/meta/name', value: 'Pictures Plus' }, { op: 'replace', path: '/version', value: '1.0.1' }]);
    const printed = await f.oad('patch', 'app.oad.json', '--patch', 'rename.json');
    assert.equal(printed.code, 0, printed.stderr);
    assertNoPictureData(printed.stdout + printed.stderr, LARGE, 'patch printed');
    assert.equal(JSON.parse(printed.stdout).assets.hero.data, undefined);
    assert.match(printed.stderr, /note: the printed definition leaves out the picture data of 2 assets: hero, logo, which output never shows; write the result with --out or --in-place to keep the pictures/);
    const pj = await f.oad('patch', 'app.oad.json', '--patch', 'rename.json', '--json');
    assertNoPictureData(pj.stdout + pj.stderr, LARGE, 'patch --json');
    assert.deepEqual(JSON.parse(pj.stdout).picturesLeftOut, ['hero', 'logo']);
    const written = await f.oad('patch', 'app.oad.json', '--patch', 'rename.json', '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Rename the app');
    assert.equal(written.code, 0, written.stderr);
    assertNoPictureData(written.stdout + written.stderr, LARGE, 'patch --in-place');
    const def = readJson(f.at('app.oad.json'));
    assert.equal(def.meta.name, 'Pictures Plus');
    assert.equal(def.assets.hero.data, encodeBase64(LARGE), 'the picture is still in the file');
    assert.equal(Object.keys(def).at(-1), 'assets');
    const historyText = readFileSync(f.at('app.oad.history.json'), 'utf8');
    assertNoPictureData(historyText, LARGE, 'the history');
    assert.doesNotMatch(historyText, /"data"/);
    const replay = await replayHistory(JSON.parse(historyText));
    assert.ok(replay.ok);
    assert.equal(await digest(replay.document), await digest(def));
    assert.equal((await f.oad('validate', 'app.oad.history.json')).code, 0);
    // A second patch extends the history, which still verifies against the file with its pictures.
    writeJson(f.at('again.json'), [{ op: 'replace', path: '/meta/description', value: 'Shows two pictures.' }, { op: 'replace', path: '/version', value: '1.0.2' }]);
    const again = await f.oad('patch', 'app.oad.json', '--patch', 'again.json', '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Describe it');
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /Updated the history app\.oad\.history\.json \(3 entries\)\./);
    assert.equal(readJson(f.at('app.oad.json')).assets.hero.data, encodeBase64(LARGE));
  } finally {
    f.done();
  }
});

test('a patch that carries picture data, or reaches into an asset\'s data, is refused with a pointer to oad asset add', async () => {
  const f = folder();
  try {
    writeApp(f.at('app.oad.json'), twoPictures());
    const before = readFileSync(f.at('app.oad.json'), 'utf8');
    const small = png(3, 3);
    const cases: [string, unknown, RegExp][] = [
      ['add.json', [{ op: 'add', path: '/assets/extra', value: entryFor(small) }], /the patch carries picture data \(at \/assets\/extra\)/],
      ['replace.json', [{ op: 'replace', path: '/assets/hero/data', value: encodeBase64(small) }], /the patch carries picture data \(at \/assets\/hero\/data\)/],
      ['copy.json', [{ op: 'copy', from: '/assets/hero/data', path: '/meta/description' }], /the patch carries picture data \(at \/assets\/hero\/data\)/],
    ];
    for (const [name, ops, message] of cases) {
      writeJson(f.at(name), ops);
      const r = await f.oad('patch', 'app.oad.json', '--patch', name, '--in-place');
      assert.equal(r.code, 1, name);
      assert.match(r.stderr, message, name);
      assert.match(r.stderr, /a patch works on the definition without the data of its pictures, so that neither it nor a history holds them: put a picture in with oad asset add app\.oad\.json <name> <picture file>; nothing was written\n$/);
      assertNoPictureData(r.stdout + r.stderr, small, name);
    }
    assert.equal(readFileSync(f.at('app.oad.json'), 'utf8'), before);
  } finally {
    f.done();
  }
});

test('patch keeps a picture under its new name when an asset is renamed, and says when a change leaves an asset without its picture', async () => {
  const f = folder();
  try {
    writeApp(f.at('app.oad.json'), twoPictures());
    writeJson(f.at('move.json'), [{ op: 'move', from: '/assets/logo', path: '/assets/badge' }, { op: 'replace', path: '/surfaces/visual/views/home/body/props/source', value: 'asset:badge' }]);
    const moved = await f.oad('patch', 'app.oad.json', '--patch', 'move.json', '--in-place');
    assert.equal(moved.code, 0, moved.stderr);
    const def = readJson(f.at('app.oad.json'));
    assert.equal(def.assets.badge.data, encodeBase64(png(16, 16)));
    assert.equal(def.assets.hero.data, encodeBase64(LARGE));
    // Giving hero the digest of another picture leaves it without one in the file.
    writeJson(f.at('swap.json'), [{ op: 'replace', path: '/assets/hero/digest', value: entryFor(gif(2, 2)).digest }, { op: 'replace', path: '/assets/hero/type', value: 'image/gif' }]);
    const swapped = await f.oad('patch', 'app.oad.json', '--patch', 'swap.json', '--in-place');
    assert.equal(swapped.code, 0, swapped.stderr);
    assert.match(swapped.stderr, /^note: the picture of the asset hero is no longer in app\.oad\.json; put it in with oad asset add app\.oad\.json hero <picture file> --replace, or from a folder of pictures with oad asset pack app\.oad\.json --from <folder>$/m);
    assert.equal(readJson(f.at('app.oad.json')).assets.hero.data, undefined);
  } finally {
    f.done();
  }
});

test('a history that holds picture data from an earlier tool loses it when patch extends it, and still verifies', async () => {
  const f = folder();
  try {
    const def = twoPictures();
    writeApp(f.at('app.oad.json'), def);
    // The first entry records the whole definition, pictures and all.
    writeJson(f.at('app.oad.history.json'), { oadHistory: '0.2', id: def.id, entries: [{ version: '1.0.0', at: '2026-01-01T00:00:00Z', by: { kind: 'person', id: 'ana' }, intent: 'Start', patch: [{ op: 'add', path: '', value: def }], digest: await digest(def) }] });
    writeJson(f.at('rename.json'), [{ op: 'replace', path: '/meta/name', value: 'Renamed' }, { op: 'replace', path: '/version', value: '1.1.0' }]);
    const r = await f.oad('patch', 'app.oad.json', '--patch', 'rename.json', '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Rename');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Took the picture data out of one earlier entry of the history; the digests it records are unchanged\./);
    const historyText = readFileSync(f.at('app.oad.history.json'), 'utf8');
    assertNoPictureData(historyText, LARGE, 'the history');
    const history = JSON.parse(historyText);
    assert.deepEqual(history.entries[0].patch, [{ op: 'add', path: '', value: { ...def, assets: { hero: entryFor(LARGE, false), logo: entryFor(png(16, 16), false) } } }], 'the first entry still records the whole definition, without picture data');
    assert.equal(history.entries[0].digest, await digest(def));
    assert.equal((await f.oad('validate', 'app.oad.history.json')).code, 0);
    assert.equal(readJson(f.at('app.oad.json')).assets.hero.data, encodeBase64(LARGE));
  } finally {
    f.done();
  }
});

test('undo keeps the pictures, and undoing the removal of a picture brings its entry back and says in one line how to put the picture in again', async () => {
  const f = folder();
  try {
    writeApp(f.at('app.oad.json'), twoPictures());
    writeJson(f.at('drop.json'), [{ op: 'remove', path: '/assets/hero' }, { op: 'replace', path: '/version', value: '1.1.0' }]);
    const dropped = await f.oad('patch', 'app.oad.json', '--patch', 'drop.json', '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Drop the hero picture');
    assert.equal(dropped.code, 0, dropped.stderr);
    assert.equal(readJson(f.at('app.oad.json')).assets.hero, undefined);
    const printed = await f.oad('undo', 'app.oad.json');
    assert.equal(printed.code, 0, printed.stderr);
    assertNoPictureData(printed.stdout + printed.stderr, png(16, 16), 'undo printed');
    const undone = await f.oad('undo', 'app.oad.json', '--in-place');
    assert.equal(undone.code, 0, undone.stderr);
    const lines = undone.stderr.split('\n').filter((l) => l.startsWith('note:'));
    assert.deepEqual(lines, ['note: the asset hero is in app.oad.json without its picture; put it in with oad asset add app.oad.json hero <picture file> --replace, or from a folder of pictures with oad asset pack app.oad.json --from <folder>']);
    const def = readJson(f.at('app.oad.json'));
    assert.deepEqual(def.assets.hero, entryFor(LARGE, false), 'the entry is back, without its picture');
    assert.equal(def.assets.logo.data, encodeBase64(png(16, 16)), 'the other picture is kept');
    assert.equal(def.version, '1.0.0');
    assertNoPictureData(readFileSync(f.at('app.oad.history.json'), 'utf8'), LARGE, 'the history');
    assert.equal((await f.oad('validate', 'app.oad.history.json')).code, 0);
    const j = await f.oad('undo', 'app.oad.json', '--dry-run', '--json');
    assert.equal(j.code, 1, 'only the first entry is left');
  } finally {
    f.done();
  }
  const g = folder();
  try {
    // The same picture under another name is still in the file, so the entry comes back with it.
    writeApp(g.at('app.oad.json'), twoPictures({ heroCopy: entryFor(LARGE) }));
    writeJson(g.at('drop.json'), [{ op: 'remove', path: '/assets/hero' }, { op: 'replace', path: '/version', value: '1.1.0' }]);
    assert.equal((await g.oad('patch', 'app.oad.json', '--patch', 'drop.json', '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Drop')).code, 0);
    const undone = await g.oad('undo', 'app.oad.json', '--in-place');
    assert.equal(undone.code, 0, undone.stderr);
    assert.doesNotMatch(undone.stderr, /note:/);
    assert.equal(readJson(g.at('app.oad.json')).assets.hero.data, encodeBase64(LARGE));
  } finally {
    g.done();
  }
});

test('upgrade keeps the pictures of a 0.1 definition, prints none of their data, and records the upgrade in a history without it', async () => {
  const f = folder();
  try {
    const bytes = pngOfLength(300_000, 12, 12);
    const doc: Def = {
      $schema: 'https://openappdefinition.org/schema/0.1/definition.schema.json',
      oad: '0.1', id: 'com.example.upgrade', version: '1.0.0', meta: { name: 'Upgrade', description: 'An app to upgrade.' },
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.1.0' } } },
      surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:image', props: { source: 'asset:hero', alt: 'A picture.' } } } } } },
      assets: { hero: entryFor(bytes) },
    };
    writeApp(f.at('app.oad.json'), doc);
    const printed = await f.oad('upgrade', 'app.oad.json');
    assertNoPictureData(printed.stdout + printed.stderr, bytes, 'upgrade printed');
    assert.equal(printed.code, 0, printed.stderr);
    assert.match(printed.stderr, /note: the printed definition leaves out the picture data of the asset hero/);
    const json = await f.oad('upgrade', 'app.oad.json', '--json');
    assertNoPictureData(json.stdout + json.stderr, bytes, 'upgrade --json');
    const out = await f.oad('upgrade', 'app.oad.json', '--out', 'up.oad.json');
    assert.equal(out.code, 0, out.stderr);
    const up = readJson(f.at('up.oad.json'));
    assert.equal(up.oad, '0.2');
    assert.equal(up.assets.hero.data, encodeBase64(bytes));
    assert.equal(Object.keys(up).at(-1), 'assets');
    // In place, with a 0.1 history beside the file that records the definition with its picture.
    writeJson(f.at('app.oad.history.json'), { oadHistory: '0.1', id: doc.id, entries: [{ version: '1.0.0', at: '2026-01-01T00:00:00Z', by: { kind: 'person', id: 'ana' }, intent: 'Start', patch: [{ op: 'add', path: '', value: doc }], digest: await digest(doc) }] });
    const history = await f.oad('upgrade', 'app.oad.history.json');
    assert.equal(history.code, 0, history.stderr);
    assertNoPictureData(history.stdout + history.stderr, bytes, 'upgrade of the history itself');
    assert.equal(JSON.parse(history.stdout).oadHistory, '0.2');
    const inPlace = await f.oad('upgrade', 'app.oad.json', '--in-place', '--by', 'person:ana');
    assert.equal(inPlace.code, 0, inPlace.stderr + inPlace.stdout);
    assertNoPictureData(inPlace.stdout + inPlace.stderr, bytes, 'upgrade --in-place');
    assert.match(inPlace.stdout, /Took the picture data out of one earlier entry of the history/);
    assert.equal(readJson(f.at('app.oad.json')).assets.hero.data, encodeBase64(bytes));
    const historyText = readFileSync(f.at('app.oad.history.json'), 'utf8');
    assertNoPictureData(historyText, bytes, 'the history');
    const replay = await replayHistory(JSON.parse(historyText));
    assert.ok(replay.ok, JSON.stringify(replay.errors));
    assert.equal(await digest(replay.document), await digest(readJson(f.at('app.oad.json'))));
  } finally {
    f.done();
  }
});

test('patch, undo and upgrade refuse a file whose picture data breaks the rules, and name the asset, not the data', async () => {
  const f = folder();
  try {
    const good = entryFor(LARGE);
    writeApp(f.at('app.oad.json'), pictureApp({ hero: { ...good, type: 'image/gif' } }));
    writeJson(f.at('rename.json'), [{ op: 'replace', path: '/meta/name', value: 'Renamed' }]);
    writeFileSync(f.at('app.oad.history.json'), '{}');
    for (const argv of [['patch', 'app.oad.json', '--patch', 'rename.json', '--in-place'], ['undo', 'app.oad.json', '--in-place']]) {
      const r = await f.oad(...argv);
      assert.equal(r.code, 1, argv[0]);
      assert.match(r.stderr, /^oad: app\.oad\.json: the picture data of the asset hero cannot be used: data is a PNG picture, so type is image\/png \(asset\.typeMismatch\); oad validate lists every problem\n$/, argv[0]);
      assertNoPictureData(r.stdout + r.stderr, LARGE, argv[0]);
    }
    writeApp(f.at('old.oad.json'), { oad: '0.1', id: 'com.example.old', version: '1.0.0', meta: { name: 'Old', description: 'Old.' }, assets: { hero: { ...good, type: 'image/gif' } } });
    const u = await f.oad('upgrade', 'old.oad.json');
    assert.equal(u.code, 1);
    assert.match(u.stderr, /the picture data of the asset hero cannot be used/);
    assertNoPictureData(u.stdout + u.stderr, LARGE, 'upgrade');
  } finally {
    f.done();
  }
});
