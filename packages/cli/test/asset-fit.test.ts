import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_BYTES, decodeBase64, digestBytesSync, pictureHasLocation } from '@openappdefinition/core';
import { run, tempDir } from './helpers.ts';
import { pictureApp, writeApp } from './pictures-app.ts';
import { NEEDS_SIPS, heicFrom, jpegFrom, noisePng, timesOf, withExif } from '../../authoring/test/fit-fixtures.ts';

type Def = Record<string, any>;

function setup(): { dir: string; app: string; tempRoot: string; done: () => void } {
  const t = tempDir();
  const app = join(t.dir, 'app.oad.json');
  writeApp(app, pictureApp(undefined));
  const tempRoot = join(t.dir, 'work');
  mkdirSync(tempRoot);
  return { dir: t.dir, app, tempRoot, done: t.done };
}

test('oad asset add makes a photo over the limit fit on a Mac, says how in its first line, and leaves the file as it was', { skip: NEEDS_SIPS }, async () => {
  const s = setup();
  try {
    const path = join(s.dir, 'photo.jpg');
    writeFileSync(path, withExif(new Uint8Array(readFileSync(jpegFrom(s.dir, noisePng(1800, 1200), 'noise'))), 1));
    const before = readFileSync(path);
    const times = timesOf(path);
    assert.ok(before.length > FLOOR_ASSET_BYTES);
    const r = await run(['asset', 'add', 'app.oad.json', 'hero', 'photo.jpg'], { cwd: s.dir, testOnlyFit: { tempRoot: s.tempRoot } });
    assert.equal(r.code, 0, r.stderr);
    const lines = r.stdout.split('\n');
    assert.match(lines[0]!, /^The photo was made smaller to fit in the app: from 1,800 by 1,200 pixels \([\d.]+ MB\) to ([\d,]+) by ([\d,]+) \([\d.]+ KB\)\.$/);
    assert.match(lines[1]!, /^Added the picture hero to app\.oad\.json: a JPEG picture of /);
    assert.equal(lines[2], 'The place where the picture was taken was removed from it.');
    const def = JSON.parse(readFileSync(s.app, 'utf8')) as Def;
    const bytes = decodeBase64(def.assets.hero.data)!;
    assert.ok(bytes.length <= FLOOR_ASSET_BYTES);
    assert.equal(def.assets.hero.digest, digestBytesSync(bytes));
    assert.equal(pictureHasLocation(bytes), false);
    assert.deepEqual(readFileSync(path), before);
    assert.deepEqual(timesOf(path), times);
    assert.deepEqual(readdirSync(s.tempRoot), []);

    // A HEIC is saved as a JPEG.
    const heic = heicFrom(s.dir, noisePng(300, 200), 'phone');
    const h = await run(['asset', 'add', 'app.oad.json', 'phone', heic], { cwd: s.dir, testOnlyFit: { tempRoot: s.tempRoot } });
    assert.equal(h.code, 0, h.stderr);
    assert.match(h.stdout, /^The photo was saved anew to fit in the app: from 300 by 200 pixels .* It was saved as a JPEG, since an app carries PNG, JPEG, WebP and GIF pictures and not HEIC\.\n/);
  } finally {
    s.done();
  }
});

test('oad asset add --no-shrink, another system and a tool that fails: refused with the size, the most allowed and what to do', async () => {
  const s = setup();
  try {
    const big = noisePng(600, 500);
    writeFileSync(join(s.dir, 'big.png'), big);
    const off = await run(['asset', 'add', 'app.oad.json', 'hero', 'big.png', '--no-shrink'], { cwd: s.dir });
    assert.equal(off.code, 1);
    assert.equal(off.stderr, `oad: big.png: the picture is ${(Math.ceil((big.length / 1024) * 10) / 10).toString()} KB, more than the 768 KB (786,432 bytes) one picture may have; making pictures smaller is turned off for these tools; nothing was written: make it smaller first, such as 2,048 pixels on its longer side as a JPEG, which fits\n`);
    const linux = await run(['asset', 'add', 'app.oad.json', 'hero', 'big.png'], { cwd: s.dir, testOnlyFit: { platform: 'linux' } });
    assert.match(linux.stderr, /; these tools make a picture smaller only on a Mac; nothing was written: make it smaller first/);
    const fails = join(s.dir, 'tool');
    writeFileSync(fails, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
    const failed = await run(['asset', 'add', 'app.oad.json', 'hero', 'big.png'], { cwd: s.dir, testOnlyFit: { platform: 'darwin', tool: fails, tempRoot: s.tempRoot } });
    assert.match(failed.stderr, /: the picture is [\d.]+ KB and 600 by 500 pixels, more than the 768 KB \(786,432 bytes\) one picture may have; the picture tool of this Mac could not make it smaller; nothing was written/);
    assert.deepEqual(readdirSync(s.tempRoot), []);
    assert.equal(JSON.parse(readFileSync(s.app, 'utf8')).assets, undefined, 'nothing was written');
    rmSync(fails);
  } finally {
    s.done();
  }
});
