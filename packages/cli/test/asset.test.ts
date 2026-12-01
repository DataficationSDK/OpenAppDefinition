import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_BYTES, FLOOR_ASSET_COUNT, FLOOR_ASSETS_DATA_CHARS, digest, digestBytesSync, encodeBase64, replayHistory } from '@openappdefinition/core';
import { readJson, run, tempDir } from './helpers.ts';
import { assertNoPictureData, entryFor, gif, jpeg, pictureApp, png, pngHeaderOnly, pngOfLength, webpLossless, writeApp } from './pictures-app.ts';

type Def = Record<string, any>;

/** A folder with an app that shows `asset:hero` and has no assets yet, and a run of oad inside it. */
function setup(def: Def = pictureApp(undefined)): { dir: string; app: string; oad: (...argv: string[]) => ReturnType<typeof run>; put: (name: string, bytes: Uint8Array) => string; done: () => void } {
  const t = tempDir();
  const app = join(t.dir, 'app.oad.json');
  writeApp(app, def);
  return {
    dir: t.dir,
    app,
    oad: (...argv) => run(argv, { cwd: t.dir }),
    put: (name, bytes) => {
      const path = join(t.dir, name);
      writeFileSync(path, bytes);
      return path;
    },
    done: t.done,
  };
}

test('oad asset add puts a picture into the file and says its name, type, pixels, size and how the app refers to it', async () => {
  const s = setup();
  try {
    const bytes = png(40, 30);
    s.put('photo.png', bytes);
    const r = await s.oad('asset', 'add', 'app.oad.json', 'hero', 'photo.png', '--credit', 'Photo by Ada Example, CC BY 4.0.', '--source', 'https://example.com/photo.png');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, `Added the picture hero to app.oad.json: a PNG picture of 40 by 30 pixels, ${bytes.length.toLocaleString('en-US')} bytes (${Math.ceil((bytes.length / 1024) * 10) / 10} KB).\n` +
      'The app refers to it as "source": "asset:hero", in the props of an image control.\n');
    assertNoPictureData(r.stdout + r.stderr, bytes);
    const text = readFileSync(s.app, 'utf8');
    const def = JSON.parse(text);
    assert.deepEqual(Object.keys(def).at(-1), 'assets', 'assets is the last member of the file');
    assert.deepEqual(Object.keys(def.assets.hero), ['type', 'digest', 'width', 'height', 'credit', 'source', 'data'], 'the long text of the picture comes last');
    assert.equal(def.assets.hero.data, encodeBase64(bytes));
    assert.equal(def.assets.hero.digest, digestBytesSync(bytes));
    assert.equal(text, `${JSON.stringify(def, null, 2)}\n`, 'indented by two spaces, as oad patch writes');
    assert.ok(!text.includes('photo.png') || text.includes('https://example.com/photo.png'), 'the path of the picture file is not written');
    assert.ok(!text.includes(s.dir), 'the folder of the picture file is not written');
    const v = await s.oad('validate', 'app.oad.json');
    assert.equal(v.code, 0, v.stdout);
    assert.match(v.stdout, /definition passes \(0 errors, 0 warnings\)/);
  } finally {
    s.done();
  }
});

test('oad asset add takes a PNG, a JPEG, a WebP and a GIF, and reads the type from the bytes whatever the file is called', async () => {
  const s = setup();
  try {
    // A name that a plain object also answers to, such as constructor, is an asset name like any other.
    const pictures: [string, Uint8Array, string][] = [['hero', png(3, 2), 'PNG'], ['photo', jpeg(16, 8), 'JPEG'], ['sprite', webpLossless(5, 7), 'WebP'], ['icon', gif(4, 4), 'GIF'], ['constructor', png(2, 3), 'PNG']];
    for (const [name, bytes, word] of pictures) {
      s.put(`${name}.bin`, bytes);
      const r = await s.oad('asset', 'add', 'app.oad.json', name, `${name}.bin`);
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, new RegExp(`^Added the picture ${name} to app\\.oad\\.json: a ${word} picture of `));
    }
    const def = readJson(s.app);
    assert.deepEqual(Object.values(def.assets).map((e: any) => e.type), ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/png']);
  } finally {
    s.done();
  }
});

test('oad asset add refuses a name that is not an asset name, a name in use without --replace, and anything but a picture; nothing is written', async () => {
  const s = setup();
  try {
    s.put('photo.png', png(4, 4));
    s.put('notes.txt', new TextEncoder().encode('not a picture at all'));
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'hero', 'photo.png')).code, 0);
    const before = readFileSync(s.app, 'utf8');
    for (const bad of ['Hero', 'hero-1', 'null', '1st', 'a'.repeat(65)]) {
      const r = await s.oad('asset', 'add', 'app.oad.json', bad, 'photo.png');
      assert.equal(r.code, 2, bad);
      assert.match(r.stderr, /is not an asset name: a name starts with a lowercase letter/, bad);
    }
    const used = await s.oad('asset', 'add', 'app.oad.json', 'hero', 'photo.png');
    assert.equal(used.code, 1);
    assert.match(used.stderr, /^oad: app\.oad\.json already has an asset named hero \(a PNG picture of 4 by 4 pixels, \d+ bytes \([\d.]+ KB\)\); give --replace to put the new picture in its place\n$/);
    const text = await s.oad('asset', 'add', 'app.oad.json', 'notes', 'notes.txt');
    assert.equal(text.code, 1);
    assert.equal(text.stderr, 'oad: notes.txt: this is not a PNG, JPEG, WebP or GIF picture whose header can be read; nothing was written\n');
    assert.equal(readFileSync(s.app, 'utf8'), before);
    for (const [flag, value, message] of [['--credit', 'x'.repeat(301), /--credit is 301 characters; a credit is one line of at most 300/], ['--credit', 'one\ntwo', /may not hold a line break/], ['--source', 'ftp://example.com/a.png', /--source is the absolute http or https address/], ['--source', '/home/ada/a.png', /--source is the absolute http or https address/]] as const) {
      const r = await s.oad('asset', 'add', 'app.oad.json', 'other', 'photo.png', flag, value);
      assert.equal(r.code, 2, `${flag} ${value}`);
      assert.match(r.stderr, message);
    }
    assert.equal(readFileSync(s.app, 'utf8'), before);
  } finally {
    s.done();
  }
});

test('oad asset add --replace puts a new picture in place of one of that name, with its own credit and source', async () => {
  const s = setup();
  try {
    s.put('a.png', png(4, 4));
    s.put('b.gif', gif(9, 3));
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'logo', 'a.png')).code, 0);
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'hero', 'a.png', '--credit', 'Old credit.')).code, 0);
    const r = await s.oad('asset', 'add', 'app.oad.json', 'hero', 'b.gif', '--replace');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Replaced the picture hero in app\.oad\.json: a GIF picture of 9 by 3 pixels, /);
    const def = readJson(s.app);
    assert.deepEqual(Object.keys(def.assets), ['logo', 'hero'], 'the replaced asset keeps its place');
    assert.equal(def.assets.hero.type, 'image/gif');
    assert.equal(def.assets.hero.credit, undefined, 'the credit of the old picture goes with it');
  } finally {
    s.done();
  }
});

test('oad asset add refuses a picture beyond what every host accepts, at each edge, and says the sizes', async () => {
  const s = setup();
  try {
    // Pixels: 4096 on a side is accepted, 4097 is not.
    s.put('wide.png', pngHeaderOnly(4096, 1));
    s.put('wider.png', pngHeaderOnly(4097, 1));
    s.put('higher.png', pngHeaderOnly(1, 4097));
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'wide', 'wide.png')).code, 0);
    // Making a picture fit is off here, so the edges are the same on any system.
    for (const [file, size] of [['wider.png', '4,097 by 1'], ['higher.png', '1 by 4,097']] as const) {
      const r = await s.oad('asset', 'add', 'app.oad.json', 'big', file, '--no-shrink');
      assert.equal(r.code, 1, file);
      assert.equal(r.stderr, `oad: ${file}: the picture is 0.1 KB and ${size} pixels, more than the 4,096 pixels a side one picture may have; making pictures smaller is turned off for these tools; nothing was written: make it smaller first, such as 2,048 pixels on its longer side as a JPEG, which fits\n`);
    }
    // Bytes: the largest picture every host accepts goes in; one byte more does not.
    s.put('largest.png', pngOfLength(FLOOR_ASSET_BYTES, 3, 3));
    s.put('over.png', pngOfLength(FLOOR_ASSET_BYTES + 1, 3, 3));
    const largest = await s.oad('asset', 'add', 'app.oad.json', 'largest', 'largest.png');
    assert.equal(largest.code, 0, largest.stderr);
    assert.match(largest.stdout, /786,432 bytes \(768 KB\)/);
    const over = await s.oad('asset', 'add', 'app.oad.json', 'over', 'over.png', '--no-shrink');
    assert.equal(over.code, 1);
    assert.equal(over.stderr, 'oad: over.png: the picture is 768.1 KB, more than the 768 KB (786,432 bytes) one picture may have; making pictures smaller is turned off for these tools; nothing was written: make it smaller first, such as 2,048 pixels on its longer side as a JPEG, which fits\n');
    assert.deepEqual(Object.keys(readJson(s.app).assets), ['wide', 'largest']);
  } finally {
    s.done();
  }
});

test('oad asset add refuses the picture that would take the file beyond the number of pictures, or the size of all of them, every host accepts', async () => {
  const s = setup();
  try {
    // 63 pictures, then the 64th goes in and the 65th does not.
    const assets: Def = {};
    for (let i = 0; i < FLOOR_ASSET_COUNT - 1; i++) assets[`p${i}`] = entryFor(png(1, 1, [i, 0, 0]));
    writeApp(s.app, pictureApp(assets, 'p0'));
    s.put('one.png', png(1, 1, [0, 1, 0]));
    s.put('two.png', png(1, 1, [0, 2, 0]));
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'last', 'one.png')).code, 0);
    const before = readFileSync(s.app, 'utf8');
    const more = await s.oad('asset', 'add', 'app.oad.json', 'more', 'two.png');
    assert.equal(more.code, 1);
    assert.equal(more.stderr, 'oad: app.oad.json: more is not added: the app would have 65 pictures, and every host accepts at most 64; nothing was written\n');
    assert.equal(readFileSync(s.app, 'utf8'), before);
    // Replacing one of the 64 makes the count no worse.
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'last', 'two.png', '--replace')).code, 0);
  } finally {
    s.done();
  }
  const t = setup();
  try {
    // Two of the largest pictures and a third that fills what is left exactly; one byte more is over.
    t.put('a.png', pngOfLength(FLOOR_ASSET_BYTES, 2, 2));
    t.put('b.png', pngOfLength(FLOOR_ASSET_BYTES, 3, 3));
    const rest = ((FLOOR_ASSETS_DATA_CHARS - 2 * (FLOOR_ASSET_BYTES / 3) * 4) / 4) * 3;
    t.put('fits.png', pngOfLength(rest, 4, 4));
    t.put('over.png', pngOfLength(rest + 1, 5, 5));
    assert.equal((await t.oad('asset', 'add', 'app.oad.json', 'hero', 'a.png')).code, 0);
    assert.equal((await t.oad('asset', 'add', 'app.oad.json', 'b', 'b.png')).code, 0);
    const before = readFileSync(t.app, 'utf8');
    const over = await t.oad('asset', 'add', 'app.oad.json', 'c', 'over.png');
    assert.equal(over.code, 1);
    assert.equal(over.stderr, 'oad: app.oad.json: c is not added: the pictures together would take 2,621,444 characters of base64, 4 more than the 2,621,440 every host accepts for all the pictures of an app; nothing was written\n');
    assert.equal(readFileSync(t.app, 'utf8'), before);
    const fits = await t.oad('asset', 'add', 'app.oad.json', 'c', 'fits.png');
    assert.equal(fits.code, 0, fits.stderr);
    const list = await t.oad('asset', 'list', 'app.oad.json');
    assert.match(list.stdout, /picture data together: 2,621,440 of 2,621,440 characters of base64 \(100%\)/);
    const v = await t.oad('validate', '--strict', 'app.oad.json');
    assert.match(v.stdout, /\(0 errors, 2 warnings\)/, 'only the two unused pictures are warned about, nothing beyond what every host accepts');
    assert.doesNotMatch(v.stdout, /BeyondFloor/);
  } finally {
    t.done();
  }
});

test('oad asset add reads a picture through a symbolic link, and refuses a folder, a link to one and a named pipe as the picture', async () => {
  const s = setup();
  try {
    const bytes = png(6, 6);
    s.put('real.png', bytes);
    symlinkSync(join(s.dir, 'real.png'), join(s.dir, 'link.png'));
    const linked = await s.oad('asset', 'add', 'app.oad.json', 'hero', 'link.png');
    assert.equal(linked.code, 0, linked.stderr);
    assert.equal(readJson(s.app).assets.hero.digest, digestBytesSync(bytes));
    mkdirSync(join(s.dir, 'folder'));
    symlinkSync(join(s.dir, 'folder'), join(s.dir, 'folder-link'));
    execFileSync('mkfifo', [join(s.dir, 'pipe')]);
    const before = readFileSync(s.app, 'utf8');
    for (const [file, message] of [['folder', /folder: is a directory, not a file/], ['folder-link', /folder-link: is a directory, not a file/], ['pipe', /pipe: not a regular file/], ['missing.png', /cannot read missing\.png: no such file/]] as const) {
      const r = await s.oad('asset', 'add', 'app.oad.json', 'other', file);
      assert.equal(r.code, 2, file);
      assert.match(r.stderr, message, file);
    }
    assert.equal(readFileSync(s.app, 'utf8'), before);
  } finally {
    s.done();
  }
});

test('oad asset remove takes a picture out, and refuses, as oad patch does, a result in which a control still refers to it', async () => {
  const s = setup();
  try {
    s.put('a.png', png(4, 4));
    s.put('b.png', png(5, 5));
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'hero', 'a.png')).code, 0);
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'spare', 'b.png')).code, 0);
    const before = readFileSync(s.app, 'utf8');
    const shown = await s.oad('asset', 'remove', 'app.oad.json', 'hero');
    assert.equal(shown.code, 1);
    assert.match(shown.stderr, /error asset\.unknown at \/surfaces\/visual\/views\/home\/body\/props\/source: /);
    assert.match(shown.stderr, /oad: app\.oad\.json: the result fails its checks after removing the asset hero \(1 error, 1 warning\); change what refers to asset:hero first, for example with oad patch; nothing was written\n$/);
    assert.equal(readFileSync(s.app, 'utf8'), before);
    const unknown = await s.oad('asset', 'remove', 'app.oad.json', 'logo');
    assert.equal(unknown.code, 1);
    assert.equal(unknown.stderr, 'oad: app.oad.json has no asset named "logo"; its assets are hero, spare\n');
    const ok = await s.oad('asset', 'remove', 'app.oad.json', 'spare');
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /^Removed the picture spare from app\.oad\.json: a PNG picture of 5 by 5 pixels, /);
    assert.deepEqual(Object.keys(readJson(s.app).assets), ['hero']);
  } finally {
    s.done();
  }
  const t = setup(pictureApp(undefined, 'hero'));
  try {
    // An app that shows no picture loses its assets member with its last picture.
    const def = pictureApp(undefined);
    def.surfaces.visual.views.home.body = { control: 'core:text', props: { value: 'No pictures here.' } };
    writeApp(t.app, def);
    t.put('a.png', png(4, 4));
    assert.equal((await t.oad('asset', 'add', 'app.oad.json', 'only', 'a.png')).code, 0);
    assert.equal((await t.oad('asset', 'remove', 'app.oad.json', 'only')).code, 0);
    assert.equal(readJson(t.app).assets, undefined);
  } finally {
    t.done();
  }
});

test('oad asset list lists each picture and the totals against what every host accepts, as text and as JSON', async () => {
  const bytes = png(40, 30);
  const missing = entryFor(gif(8, 8), false);
  const s = setup(pictureApp({ hero: { ...entryFor(bytes, false), credit: 'Photo by Ada Example.', source: 'https://example.com/hero.png', data: encodeBase64(bytes) }, logo: missing }));
  try {
    const r = await s.oad('asset', 'list', 'app.oad.json');
    assert.equal(r.code, 0, r.stderr);
    const chars = encodeBase64(bytes).length;
    const lines = r.stdout.split('\n');
    assert.deepEqual(lines.slice(0, 5), [
      'app.oad.json has 2 assets:',
      `  hero: a PNG picture of 40 by 30 pixels, ${bytes.length.toLocaleString('en-US')} bytes (${Math.ceil((bytes.length / 1024) * 10) / 10} KB)`,
      '    credit: Photo by Ada Example.',
      '    source: https://example.com/hero.png',
      '  logo: a GIF picture of 8 by 8 pixels; its picture is not in this file',
    ]);
    assert.equal(lines[5], 'Against what every host accepts:');
    assert.equal(lines[6], '  assets: 2 of 64');
    assert.match(lines[7]!, new RegExp(`^  picture data together: ${chars.toLocaleString('en-US')} of 2,621,440 characters of base64 \\(`));
    assert.match(lines[8]!, /^  largest picture: hero, /);
    assert.match(lines[9]!, /^  the definition without picture data: [\d,]+ of 2,621,440 bytes/);
    assertNoPictureData(r.stdout, bytes);
    const j = await s.oad('asset', 'list', '--json', 'app.oad.json');
    const out = JSON.parse(j.stdout);
    assert.deepEqual(out.assets.map((a: Def) => [a.name, a.inFile, a.bytes ?? null, a.width]), [['hero', true, bytes.length, 40], ['logo', false, null, 8]]);
    assert.deepEqual(out.totals.assets, { count: 2, floor: 64 });
    assert.equal(out.totals.characters.count, chars);
    assert.deepEqual(out.beyondFloor, []);
    assertNoPictureData(j.stdout, bytes);
    const none = setup();
    try {
      assert.match((await none.oad('asset', 'list', 'app.oad.json')).stdout, /^app\.oad\.json carries no pictures\.\n/);
    } finally {
      none.done();
    }
  } finally {
    s.done();
  }
});

test('oad asset unpack --to writes each picture as <name>.<ending> and the file without picture data, with the same digest', async () => {
  const pictures: [string, Uint8Array, string][] = [['hero', png(3, 2), 'png'], ['photo', jpeg(16, 8), 'jpg'], ['sprite', webpLossless(5, 7), 'webp'], ['icon', gif(4, 4), 'gif']];
  const assets: Def = {};
  for (const [name, bytes] of pictures) assets[name] = entryFor(bytes);
  const s = setup(pictureApp(assets));
  try {
    const digestBefore = await digest(readJson(s.app));
    const r = await s.oad('asset', 'unpack', 'app.oad.json', '--to', 'pictures');
    assert.equal(r.code, 0, r.stderr);
    for (const [name, bytes, ending] of pictures) {
      assert.deepEqual(new Uint8Array(readFileSync(join(s.dir, 'pictures', `${name}.${ending}`))), bytes, name);
      assert.match(r.stdout, new RegExp(`^Wrote pictures/${name}\\.${ending}: a `, 'm'));
    }
    assert.match(r.stdout, /^Wrote app\.oad\.json without the data of its 4 pictures, [\d,]+ bytes \([\d.]+ KB\) smaller\.\noad asset pack app\.oad\.json --from pictures puts them back\.\n$/m);
    const def = readJson(s.app);
    assert.ok(Object.values(def.assets).every((e: any) => e.data === undefined));
    assert.equal(await digest(def), digestBefore);
    // Once the file carries no picture data, there is nothing to unpack.
    const again = await s.oad('asset', 'unpack', 'app.oad.json', '--to', 'pictures');
    assert.equal(again.code, 0);
    assert.equal(again.stdout, 'app.oad.json carries no picture data; nothing was written.\n');
  } finally {
    s.done();
  }
});

test('oad asset unpack overwrites nothing without --force, refuses to throw pictures away without --to or --discard, and --out leaves the file as it was', async () => {
  const bytes = png(6, 6);
  const s = setup(pictureApp({ hero: entryFor(bytes), heroa: entryFor(png(2, 2)), heroA: entryFor(png(3, 3)) }));
  try {
    const before = readFileSync(s.app, 'utf8');
    mkdirSync(join(s.dir, 'pictures'));
    writeFileSync(join(s.dir, 'pictures', 'hero.png'), 'something else');
    const kept = await s.oad('asset', 'unpack', 'app.oad.json', '--to', 'pictures');
    assert.equal(kept.code, 1);
    assert.equal(kept.stderr, 'oad: pictures already holds hero.png; give --force to replace it; nothing was written\n');
    assert.equal(readFileSync(s.app, 'utf8'), before);
    assert.equal(readFileSync(join(s.dir, 'pictures', 'hero.png'), 'utf8'), 'something else');
    for (const argv of [['asset', 'unpack', 'app.oad.json'], ['asset', 'unpack', 'app.oad.json', '--out', 'app.oad.json'], ['asset', 'unpack', 'app.oad.json', '--force'], ['asset', 'unpack', 'app.oad.json', '--to', 'x', '--discard'], ['asset', 'unpack', 'app.oad.json', '--out', 'small.oad.json', '--discard']]) {
      const r = await s.oad(...argv);
      assert.equal(r.code, 2, argv.join(' '));
    }
    assert.match((await s.oad('asset', 'unpack', 'app.oad.json')).stderr, /throws the pictures away: give --to <folder> to keep them there, --out <file> to write the definition elsewhere, or --discard/);
    assert.equal(readFileSync(s.app, 'utf8'), before);
    const out = await s.oad('asset', 'unpack', 'app.oad.json', '--out', 'small.oad.json');
    assert.equal(out.code, 0, out.stderr);
    assert.equal(readFileSync(s.app, 'utf8'), before, '--out leaves the file as it was');
    assert.ok(Object.values(readJson(join(s.dir, 'small.oad.json')).assets).every((e: any) => e.data === undefined));
    const forced = await s.oad('asset', 'unpack', 'app.oad.json', '--to', 'pictures', '--force');
    assert.equal(forced.code, 0, forced.stderr);
    assert.deepEqual(new Uint8Array(readFileSync(join(s.dir, 'pictures', 'hero.png'))), bytes);
    // heroa and heroA would be one file where letter case is ignored, so the second gets a number.
    assert.deepEqual(readdirSync(join(s.dir, 'pictures')).sort(), ['hero.png', 'heroA-2.png', 'heroa.png']);
  } finally {
    s.done();
  }
  const d = setup(pictureApp({ hero: entryFor(png(6, 6)) }));
  try {
    const r = await d.oad('asset', 'unpack', 'app.oad.json', '--discard');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /The pictures were discarded; app\.oad\.json still names them by digest\./);
    assert.equal(readJson(d.app).assets.hero.data, undefined);
  } finally {
    d.done();
  }
});

test('unpack --to then pack --from gives the same file byte for byte when oad wrote it, and the same digest and pictures otherwise', async () => {
  const s = setup();
  try {
    s.put('a.png', pngOfLength(FLOOR_ASSET_BYTES - 1000, 40, 30));
    s.put('b.jpg', jpeg(32, 16));
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'hero', 'a.png', '--credit', 'Ada.')).code, 0);
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'photo', 'b.jpg')).code, 0);
    const written = readFileSync(s.app, 'utf8');
    assert.equal((await s.oad('asset', 'unpack', 'app.oad.json', '--to', 'pictures')).code, 0);
    const back = await s.oad('asset', 'pack', 'app.oad.json', '--from', 'pictures');
    assert.equal(back.code, 0, back.stderr);
    assert.equal(back.stdout, `Put in hero from pictures/hero.png: a PNG picture of 40 by 30 pixels, 785,432 bytes (767.1 KB).\nPut in photo from pictures/photo.jpg: ${'a JPEG picture of 32 by 16 pixels'}, ${readFileSync(join(s.dir, 'b.jpg')).length} bytes (${Math.ceil((readFileSync(join(s.dir, 'b.jpg')).length / 1024) * 10) / 10} KB).\nWrote app.oad.json.\n`);
    assert.equal(readFileSync(s.app, 'utf8'), written, 'byte for byte: the data goes back as the last member of each entry, and assets stays last');
  } finally {
    s.done();
  }
  // A file written by hand, with data in the middle of its entry and assets first, comes back with the same digest and pictures, in the form oad writes.
  const bytes = png(7, 7);
  const made = entryFor(bytes);
  const hand = { assets: { hero: { type: made.type, data: made.data, digest: made.digest } }, ...pictureApp(undefined) };
  const t = setup(hand);
  try {
    writeFileSync(t.app, JSON.stringify(hand, null, 4));
    const digestBefore = await digest(hand);
    assert.equal((await t.oad('asset', 'unpack', 'app.oad.json', '--to', 'pictures')).code, 0);
    assert.equal((await t.oad('asset', 'pack', 'app.oad.json', '--from', 'pictures')).code, 0);
    const after = readJson(t.app);
    assert.equal(await digest(after), digestBefore);
    assert.equal(after.assets.hero.data, made.data);
    assert.equal(Object.keys(after).at(-1), 'assets');
  } finally {
    t.done();
  }
});

test('oad asset pack finds pictures by digest whatever the files are called, passes over other files, folders and links, and exits 1 while some are missing', async () => {
  const hero = png(10, 10);
  const logo = gif(3, 3);
  const icon = png(2, 2, [1, 2, 3]);
  const s = setup(pictureApp({ hero: entryFor(hero, false), logo: entryFor(logo, false), icon: entryFor(icon, false), heroAgain: entryFor(hero, false) }));
  try {
    const folder = join(s.dir, 'stuff');
    mkdirSync(join(folder, 'deeper'), { recursive: true });
    writeFileSync(join(folder, 'IMG_0001.dat'), hero);
    writeFileSync(join(folder, 'readme.txt'), 'a note');
    writeFileSync(join(folder, 'other.png'), png(11, 11));
    writeFileSync(join(folder, 'deeper', 'logo.gif'), logo);
    writeFileSync(join(s.dir, 'icon.png'), icon);
    symlinkSync(join(s.dir, 'icon.png'), join(folder, 'icon.png'));
    const r = await s.oad('asset', 'pack', 'app.oad.json', '--from', 'stuff');
    assert.equal(r.code, 1, 'some assets are still without their picture');
    assert.equal(r.stdout, `Put in hero from stuff/IMG_0001.dat: a PNG picture of 10 by 10 pixels, ${hero.length} bytes (${Math.ceil((hero.length / 1024) * 10) / 10} KB).\nPut in heroAgain from stuff/IMG_0001.dat: a PNG picture of 10 by 10 pixels, ${hero.length} bytes (${Math.ceil((hero.length / 1024) * 10) / 10} KB).\nWrote app.oad.json.\n`);
    assert.equal(r.stderr, 'oad: 2 assets of app.oad.json are still without their pictures:\n  logo: no regular file in stuff has its digest\n  icon: no regular file in stuff has its digest\n');
    const def = readJson(s.app);
    assert.equal(def.assets.hero.data, encodeBase64(hero));
    assert.equal(def.assets.logo.data, undefined, 'a file below the folder is not read');
    assert.equal(def.assets.icon.data, undefined, 'a symbolic link is not followed');
    const v = await s.oad('validate', 'app.oad.json');
    assert.equal(v.code, 0, v.stdout);
    // A folder with nothing wanted writes nothing; --out writes elsewhere.
    const nothing = await s.oad('asset', 'pack', 'app.oad.json', '--from', 'stuff');
    assert.equal(nothing.code, 1);
    assert.equal(nothing.stdout, 'Nothing was written.\n');
    writeFileSync(join(folder, 'x'), logo);
    const before = readFileSync(s.app, 'utf8');
    const out = await s.oad('asset', 'pack', 'app.oad.json', '--from', 'stuff', '--out', 'full.oad.json');
    assert.equal(out.code, 1);
    assert.match(out.stdout, /^Put in logo from stuff\/x: /);
    assert.equal(readFileSync(s.app, 'utf8'), before);
    assert.equal(readJson(join(s.dir, 'full.oad.json')).assets.logo.data, encodeBase64(logo));
    // A folder of more files than pack looks through is refused before any is read.
    mkdirSync(join(s.dir, 'crowded'));
    for (let i = 0; i <= 1000; i++) writeFileSync(join(s.dir, 'crowded', `f${i}`), '');
    const crowded = await s.oad('asset', 'pack', 'app.oad.json', '--from', 'crowded');
    assert.equal(crowded.code, 1);
    assert.equal(crowded.stderr, 'oad: crowded holds more than 1,000 files, and pack looks through at most 1,000 files: keep the pictures in a folder of their own; nothing was written\n');
    const missingFolder = await s.oad('asset', 'pack', 'app.oad.json', '--from', 'nowhere');
    assert.equal(missingFolder.code, 2);
    assert.match(missingFolder.stderr, /cannot read the folder nowhere: no such folder/);
  } finally {
    s.done();
  }
});

test('oad asset add and remove record the change in the history beside the file, which never holds picture data and still verifies', async () => {
  const s = setup();
  try {
    const bytes = pngOfLength(200_000, 8, 8);
    s.put('a.png', bytes);
    s.put('b.png', png(2, 2));
    // A history is started by a patch that keeps the app as it is apart from its version.
    s.put('bump.json', new TextEncoder().encode(JSON.stringify([{ op: 'replace', path: '/version', value: '1.0.1' }])));
    assert.equal((await s.oad('asset', 'add', 'app.oad.json', 'hero', 'a.png')).code, 0);
    const p = await s.oad('patch', 'app.oad.json', '--patch', 'bump.json', '--in-place', '--history', '--by', 'agent:editor', '--intent', 'Start a history');
    assert.equal(p.code, 0, p.stderr);
    const noBy = await s.oad('asset', 'add', 'app.oad.json', 'spare', 'b.png');
    assert.equal(noBy.code, 2);
    assert.match(noBy.stderr, /a history is beside the file \(app\.oad\.history\.json\); give --by person:<id> or --by agent:<id> to record the change in it/);
    const added = await s.oad('asset', 'add', 'app.oad.json', 'spare', 'b.png', '--by', 'person:ana');
    assert.equal(added.code, 0, added.stderr);
    assert.match(added.stdout, /Updated the history app\.oad\.history\.json \(3 entries\)\.\n$/);
    const removed = await s.oad('asset', 'remove', 'app.oad.json', 'spare', '--by', 'person:ana', '--intent', 'Drop the spare picture');
    assert.equal(removed.code, 0, removed.stderr);
    const historyText = readFileSync(join(s.dir, 'app.oad.history.json'), 'utf8');
    assertNoPictureData(historyText, bytes, 'the history');
    assert.doesNotMatch(historyText, /"data"/);
    const history = JSON.parse(historyText);
    assert.deepEqual(history.entries.map((e: Def) => e.intent), ['Recorded the existing definition as the start of its history', 'Start a history', 'Added the picture spare', 'Drop the spare picture']);
    const replay = await replayHistory(history);
    assert.ok(replay.ok);
    assert.equal(await digest(replay.document), await digest(readJson(s.app)));
    assert.equal((await s.oad('validate', 'app.oad.history.json')).code, 0);
    const noHistory = setup();
    try {
      noHistory.put('a.png', png(2, 2));
      const r = await noHistory.oad('asset', 'add', 'app.oad.json', 'hero', 'a.png', '--by', 'person:ana');
      assert.equal(r.code, 2);
      assert.match(r.stderr, /--by and --intent record the change in the history beside the file, and there is none/);
    } finally {
      noHistory.done();
    }
  } finally {
    s.done();
  }
});

test('oad asset refuses a file whose picture data breaks the rules, a document that is not a definition, and an unknown action', async () => {
  const bytes = png(4, 4);
  const entry = entryFor(bytes);
  const s = setup(pictureApp({ hero: { ...entry, digest: entryFor(png(5, 5)).digest } }));
  try {
    for (const argv of [['list', 'app.oad.json'], ['unpack', 'app.oad.json', '--to', 'p'], ['pack', 'app.oad.json', '--from', '.'], ['remove', 'app.oad.json', 'hero']]) {
      const r = await s.oad('asset', ...argv);
      assert.equal(r.code, 1, argv.join(' '));
      assert.match(r.stderr, /^oad: app\.oad\.json: the picture data of the asset hero cannot be used: the bytes of data have the digest sha256-[\w-]+, not the one digest gives \(asset\.digestMismatch\); oad validate lists every problem\n$/);
      assertNoPictureData(r.stdout + r.stderr, bytes);
    }
    assert.ok(!existsSync(join(s.dir, 'p')));
    writeFileSync(join(s.dir, 'cat.oadcatalog.json'), JSON.stringify({ oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0' }));
    const catalog = await s.oad('asset', 'list', 'cat.oadcatalog.json');
    assert.equal(catalog.code, 1);
    assert.match(catalog.stderr, /this is a catalog, not a definition/);
    // A file with an asset whose name is not an asset name has no picture written outside the folder, and the name is shown safely.
    writeApp(join(s.dir, 'odd.oad.json'), pictureApp({ '../escape': entryFor(bytes), 'bell\u0007': entryFor(png(2, 2)) }));
    const odd = await s.oad('asset', 'unpack', 'odd.oad.json', '--to', 'out');
    assert.equal(odd.code, 1);
    assert.match(odd.stderr, /"\.\.\/escape" is not an asset name, so no file is named after it/);
    assert.ok(!existsSync(join(s.dir, 'escape.png')) && !existsSync(join(s.dir, 'out')));
    const listed = await s.oad('asset', 'list', 'odd.oad.json');
    assert.match(listed.stdout, /^  bell\\u0007: /m);
    assert.doesNotMatch(listed.stdout, /\u0007/);
    const unknown = await s.oad('asset', 'frob', 'app.oad.json');
    assert.equal(unknown.code, 2);
    assert.match(unknown.stderr, /unknown action "frob"; the actions are add, remove, list, unpack, pack/);
    assert.equal((await s.oad('asset')).code, 2);
  } finally {
    s.done();
  }
});
