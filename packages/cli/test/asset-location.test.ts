import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeBase64, digestBytesSync, pictureHasLocation, removePictureLocation } from '@openappdefinition/core';
import { run, tempDir } from './helpers.ts';
import { assertNoPictureData, entryFor, pictureApp, writeApp } from './pictures-app.ts';
import { jpegWith, pngWith } from '../../core/test/located-pictures.ts';

type Def = Record<string, any>;

const LOCATED = { exif: { gps: 'full' as const }, xmp: true, profile: true };
const PLAIN = { exif: { gps: false as const }, xmp: false, profile: true };

function setup(def: Def = pictureApp(undefined)): { dir: string; app: string; oad: (...argv: string[]) => ReturnType<typeof run>; done: () => void } {
  const t = tempDir();
  const app = join(t.dir, 'app.oad.json');
  writeApp(app, def);
  return { dir: t.dir, app, oad: (...argv) => run(argv, { cwd: t.dir }), done: t.done };
}

const SENTENCE = 'The place where the picture was taken was removed from it.';

test('oad asset add removes the place where a photo was taken before its digest is taken, and says so in one sentence', async () => {
  const s = setup();
  try {
    const photo = jpegWith(LOCATED);
    writeFileSync(join(s.dir, 'photo.jpg'), photo);
    const r = await s.oad('asset', 'add', 'app.oad.json', 'hero', 'photo.jpg');
    assert.equal(r.code, 0, r.stderr);
    const lines = r.stdout.split('\n');
    assert.match(lines[0]!, /^Added the picture hero to app\.oad\.json: a JPEG picture of 7 by 9 pixels/);
    assert.equal(lines[1], SENTENCE);
    assertNoPictureData(r.stdout + r.stderr, photo);
    const def = JSON.parse(readFileSync(s.app, 'utf8'));
    const carried = decodeBase64(def.assets.hero.data)!;
    assert.equal(pictureHasLocation(carried), false);
    assert.deepEqual(carried, removePictureLocation(photo).bytes);
    assert.equal(def.assets.hero.digest, digestBytesSync(carried), 'the digest is of the bytes without the location');
    assert.deepEqual(readFileSync(join(s.dir, 'photo.jpg')), Buffer.from(photo), 'the picture file is not changed');

    // A picture with no location is put in byte for byte, and nothing is said of it.
    const plain = pngWith({ exif: { gps: false }, xmp: false });
    writeFileSync(join(s.dir, 'plain.png'), plain);
    const p = await s.oad('asset', 'add', 'app.oad.json', 'logo', 'plain.png');
    assert.equal(p.code, 0, p.stderr);
    assert.ok(!p.stdout.includes('taken'));
    assert.deepEqual(decodeBase64(JSON.parse(readFileSync(s.app, 'utf8')).assets.logo.data), plain);
  } finally {
    s.done();
  }
});

test('a picture that came in a file is not changed, and oad validate and oad asset list warn about it, naming oad asset clean', async () => {
  const photo = jpegWith(LOCATED);
  const s = setup(pictureApp({ hero: entryFor(photo), plain: entryFor(jpegWith(PLAIN)) }));
  try {
    const before = readFileSync(s.app, 'utf8');
    const v = await s.oad('validate', 'app.oad.json');
    assert.equal(v.code, 0, 'a warning, never an error: the app is valid');
    assert.match(v.stdout, /warning asset\.location at \/assets\/hero\/data: the picture of the asset hero tells where it was taken: .*oad asset clean removes it/);
    assert.ok(!v.stdout.includes('asset.location at /assets/plain'));
    assert.match(v.stdout, /definition passes \(0 errors, \d+ warnings?\)/);
    const vj = JSON.parse((await s.oad('validate', '--json', 'app.oad.json')).stdout);
    assert.deepEqual(vj.files[0].diagnostics.filter((d: Def) => d.code === 'asset.location').map((d: Def) => d.pointer), ['/assets/hero/data']);
    const strict = await s.oad('validate', '--strict', 'app.oad.json');
    assert.equal(strict.code, 1, 'with --strict, warnings count');

    const l = await s.oad('asset', 'list', 'app.oad.json');
    assert.equal(l.code, 0);
    assert.match(l.stdout, /\n {4}warning: the picture of the asset hero tells where it was taken: .*oad asset clean removes it\n/);
    assert.equal(l.stdout.match(/warning:/g)?.length, 1);
    const lj = JSON.parse((await s.oad('asset', 'list', '--json', 'app.oad.json')).stdout);
    assert.deepEqual(lj.assets.map((a: Def) => [a.name, a.location]), [['hero', true], ['plain', false]]);
    assert.deepEqual(lj.warnings.map((w: Def) => w.name), ['hero']);
    assertNoPictureData(v.stdout + l.stdout, photo);
    assert.equal(readFileSync(s.app, 'utf8'), before, 'looking changes nothing');
  } finally {
    s.done();
  }
});

test('oad asset clean removes the location from the carried pictures, writes the new digests, and says what it did for each', async () => {
  const photo = jpegWith(LOCATED);
  const logo = pngWith({ xmp: true });
  const plain = jpegWith(PLAIN);
  const s = setup(pictureApp({ hero: entryFor(photo), logo: entryFor(logo), plain: entryFor(plain), away: entryFor(plain, false) }));
  try {
    // To another file: the file itself stays as it was.
    const before = readFileSync(s.app, 'utf8');
    const o = await s.oad('asset', 'clean', 'app.oad.json', 'hero', '--out', 'clean.oad.json');
    assert.equal(o.code, 0, o.stderr);
    assert.equal(readFileSync(s.app, 'utf8'), before);
    const copy = JSON.parse(readFileSync(join(s.dir, 'clean.oad.json'), 'utf8'));
    assert.equal(pictureHasLocation(decodeBase64(copy.assets.hero.data)!), false);
    assert.equal(pictureHasLocation(decodeBase64(copy.assets.logo.data)!), true, 'only the named picture');

    const r = await s.oad('asset', 'clean', 'app.oad.json');
    assert.equal(r.code, 0, r.stderr);
    const cleanHero = removePictureLocation(photo).bytes;
    const cleanLogo = removePictureLocation(logo).bytes;
    assert.equal(r.stdout, [
      `hero: ${SENTENCE} Its digest is now ${digestBytesSync(cleanHero)}.`,
      `logo: ${SENTENCE} Its digest is now ${digestBytesSync(cleanLogo)}.`,
      'plain: its picture does not say where it was taken; it is as it was.',
      'away: its picture is not in this file, so nothing was done.',
      'Wrote app.oad.json.',
      '',
    ].join('\n'));
    const def = JSON.parse(readFileSync(s.app, 'utf8'));
    assert.equal(def.assets.hero.digest, digestBytesSync(cleanHero));
    assert.deepEqual(decodeBase64(def.assets.hero.data), cleanHero);
    assert.equal(def.assets.plain.digest, digestBytesSync(plain));
    const v = await s.oad('validate', 'app.oad.json');
    assert.ok(!v.stdout.includes('asset.location'), v.stdout);

    const again = await s.oad('asset', 'clean', 'app.oad.json');
    assert.match(again.stdout, /Nothing was written\.\n$/);
    const unknown = await s.oad('asset', 'clean', 'app.oad.json', 'nobody');
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /has no asset named "nobody"; its assets are hero, logo, plain, away; nothing was written/);
  } finally {
    s.done();
  }
});

test('oad asset clean records the change in the history beside the file, as add does, and asks who made it', async () => {
  const photo = jpegWith(LOCATED);
  const def = pictureApp({ hero: entryFor(photo) });
  const s = setup(def);
  try {
    // A history is started by a patch that keeps the app as it is apart from its version.
    writeFileSync(join(s.dir, 'bump.json'), JSON.stringify([{ op: 'replace', path: '/version', value: '1.0.1' }]));
    const p = await s.oad('patch', 'app.oad.json', '--patch', 'bump.json', '--in-place', '--history', '--by', 'person:ada', '--intent', 'Start a history');
    assert.equal(p.code, 0, p.stderr);
    const refused = await s.oad('asset', 'clean', 'app.oad.json');
    assert.equal(refused.code, 2);
    assert.match(refused.stderr, /give --by person:<id> or --by agent:<id>/);
    const r = await s.oad('asset', 'clean', 'app.oad.json', '--by', 'person:ada');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Updated the history app\.oad\.history\.json \(3 entries\)\./);
    const kept = JSON.parse(readFileSync(join(s.dir, 'app.oad.history.json'), 'utf8'));
    assert.equal(kept.entries.at(-1).intent, 'Removed the place where the picture hero was taken');
    assert.ok(!JSON.stringify(kept).includes('"data"'), 'the history holds no picture data');
    const withOut = await s.oad('asset', 'clean', 'app.oad.json', '--out', 'x.oad.json', '--by', 'person:ada');
    assert.equal(withOut.code, 2);
  } finally {
    s.done();
  }
});

test('oad asset pack puts back a picture as it is: a file someone else made is not changed', async () => {
  const photo = jpegWith(LOCATED);
  const s = setup(pictureApp({ hero: entryFor(photo, false) }));
  try {
    writeFileSync(join(s.dir, 'hero.jpg'), photo);
    const r = await s.oad('asset', 'pack', 'app.oad.json', '--from', '.');
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(decodeBase64(JSON.parse(readFileSync(s.app, 'utf8')).assets.hero.data), photo);
    assert.match((await s.oad('validate', 'app.oad.json')).stdout, /asset\.location/);
  } finally {
    s.done();
  }
});
