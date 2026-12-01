/**
 * Making a person's own picture fit: on a Mac a file given by path that is
 * over the byte limit, over 4096 pixels a side, or a HEIC is made smaller
 * with the picture tool of the Mac, and the result says what was done with
 * the numbers; everywhere else, and for a picture from the web or given as
 * data, it is refused in words that give its size, the most allowed and what
 * to do. The person's file is never changed, and nothing is left in the
 * temporary folder.
 *
 * The tests that use the tool for real run only on macOS. The others run
 * everywhere, with a stand-in for the tool.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FLOOR_ASSET_BYTES, decodeBase64, encodeBase64, pictureHasLocation, pictureOrientation, readPictureHeader } from '@openappdefinition/core';
import { connected } from './server-helpers.ts';
import { counter } from './drafts-fixtures.ts';
import { TEST_CA, httpsServer, leadTo, publicNames } from './fetch-bytes-fixtures.ts';
import { HAS_SIPS, NEEDS_SIPS, animatedGif, halvesPng, heicFrom, jpegFrom, noisePng, standIn, timesOf, withExif } from './fit-fixtures.ts';
import type { AuthoringServerOptions } from '../src/server.ts';
import { Browser, CHROME, serve } from '../../web/test/playground-browser.ts';

const FITTED = /^The (photo|picture) was made smaller to fit in the app: from (\d+) by (\d+) pixels \(([\d.]+ [KM]B)\) to (\d+) by (\d+) \(([\d.]+ KB)\)\.(?: (.*))?$/;

/** A drafts folder with an app, a folder of the test's own for its pictures, and an empty temporary folder for the tool's work. */
async function withApp(t: Parameters<typeof connected>[0], options: Partial<AuthoringServerOptions> = {}) {
  const tempRoot = join(process.env['TMPDIR'] ?? '/tmp', `fit-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tempRoot, { recursive: true });
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));
  const c = await connected(t, { screen: false, ...options, testOnlyFit: { tempRoot, ...options.testOnlyFit } });
  const made = await c.call('create_app', { name: 'board', definition: counter(), intent: 'A counter with a photo' });
  assert.equal(made.isError, false, made.text);
  const pictures = join(c.root, 'pictures');
  mkdirSync(pictures, { recursive: true });
  return { c, tempRoot, pictures };
}

/** The entry and the bytes an asset carries in the file of the draft. */
function carried(folder: string, asset: string): { entry: Record<string, unknown>; bytes: Uint8Array } {
  const value = JSON.parse(readFileSync(join(folder, 'board', 'app.oad.json'), 'utf8')) as { assets: Record<string, Record<string, unknown>> };
  const entry = value.assets[asset]!;
  return { entry, bytes: decodeBase64(entry['data'])! };
}

/** True when the text holds a run of the base64 of any of the pictures. */
function holdsBase64(text: string, pictures: readonly Uint8Array[]): boolean {
  for (const bytes of pictures) {
    const b64 = encodeBase64(bytes);
    for (let at = 0; at + 40 <= b64.length; at += 4000) if (text.includes(b64.slice(at, at + 40))) return true;
  }
  return false;
}

test('a photo over the byte limit is made smaller, its file left as it is and nothing left behind', { skip: NEEDS_SIPS }, async (t) => {
  const { c, tempRoot, pictures } = await withApp(t);
  const path = jpegFrom(pictures, noisePng(1800, 1200), 'noise');
  const before = new Uint8Array(readFileSync(path));
  assert.ok(before.length > FLOOR_ASSET_BYTES, `${before.length} bytes`);
  const times = timesOf(path);
  const added = await c.call('add_asset', { name: 'board', asset: 'hero', path });
  assert.equal(added.isError, false, added.text);
  const first = added.text.split('\n')[0]!;
  const m = FITTED.exec(first);
  assert.ok(m !== null, first);
  assert.deepEqual([m[1], m[2], m[3]], ['photo', '1800', '1200']);
  const { entry, bytes } = carried(c.folder, 'hero');
  assert.deepEqual([entry['type'], entry['width'], entry['height']], ['image/jpeg', Number(m[5]), Number(m[6])]);
  assert.ok(bytes.length <= FLOOR_ASSET_BYTES);
  assert.ok(Number(m[5]) < 1800 && Number(m[5]) / Number(m[6]) > 1.49 && Number(m[5]) / Number(m[6]) < 1.51, 'the same shape');
  assert.match(added.text.split('\n')[1]!, /^Added the asset "hero" to "board": a JPEG picture of /);
  assert.deepEqual(new Uint8Array(readFileSync(path)), before, 'the person\'s file has the same bytes');
  assert.deepEqual(timesOf(path), times, 'and the same times');
  assert.deepEqual(readdirSync(tempRoot), [], 'nothing is left in the temporary folder');
  assert.equal(holdsBase64(added.text, [before, bytes]), false, 'the result holds no picture data');
});

test('a turned photo over 4096 pixels a side is made smaller and still shows upright, at the size said', { skip: NEEDS_SIPS }, async (t) => {
  const { c, tempRoot, pictures } = await withApp(t);
  // Stored 4800 by 3000 with its left half red; orientation 6 turns it a quarter clockwise, so it shows 3000 by 4800 with red on top.
  const stored = new Uint8Array(readFileSync(jpegFrom(pictures, halvesPng(4800, 3000), 'halves', 90)));
  const path = join(pictures, 'upright.jpg');
  writeFileSync(path, withExif(stored, 6));
  const added = await c.call('add_asset', { name: 'board', asset: 'hero', path });
  assert.equal(added.isError, false, added.text);
  const m = FITTED.exec(added.text.split('\n')[0]!);
  assert.ok(m !== null, added.text);
  assert.deepEqual([m[2], m[3], m[5], m[6]], ['3000', '4800', '1280', '2048'], 'the sizes as the photo shows');
  assert.match(added.text, /^The place where the picture was taken was removed from it\.$/m, 'the tool kept the location, and the door removed it');
  const { entry, bytes } = carried(c.folder, 'hero');
  assert.deepEqual([entry['width'], entry['height']], [1280, 2048], 'the entry gives the size the photo shows at, as the sentence does');
  assert.equal(pictureOrientation(bytes), 6, 'the orientation is kept');
  assert.equal(pictureHasLocation(bytes), false);
  assert.deepEqual(readdirSync(tempRoot), []);

  if (CHROME === undefined || CHROME === '') return;
  // In a real browser: the size said, and red on top.
  const site = join(pictures, 'site');
  mkdirSync(site);
  writeFileSync(join(site, 'photo.jpg'), bytes);
  const served = await serve(site, '/', { '/page.html': { body: '<!doctype html><img id="p" src="/photo.jpg">' } });
  const b = await Browser.start(CHROME, 800, 600);
  try {
    await b.send('Page.navigate', { url: `${served.origin}/page.html` });
    type Seen = { w: number; h: number; top: number[]; bottom: number[] };
    let seen = null as Seen | null;
    for (let i = 0; i < 100 && seen === null; i++) {
      seen = (await b.value(`(() => { const img = document.getElementById('p'); if (!img || !img.complete || img.naturalWidth === 0) return null;
        const cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight; const g = cv.getContext('2d'); g.drawImage(img, 0, 0);
        return { w: img.naturalWidth, h: img.naturalHeight, top: [...g.getImageData(cv.width / 2, 100, 1, 1).data], bottom: [...g.getImageData(cv.width / 2, cv.height - 100, 1, 1).data] }; })()`)) as Seen | null;
      if (seen === null) await new Promise((r) => setTimeout(r, 100));
    }
    if (seen === null) throw new Error('the photo did not load');
    assert.deepEqual([seen.w, seen.h], [1280, 2048]);
    assert.ok(seen.top[0]! > 180 && seen.top[2]! < 80, `red on top: ${seen.top.join(',')}`);
    assert.ok(seen.bottom[2]! > 180 && seen.bottom[0]! < 80, `blue below: ${seen.bottom.join(',')}`);
  } finally {
    await b.stop();
    await served.close();
  }
});

test('a HEIC is saved as a JPEG, and the result says why', { skip: NEEDS_SIPS }, async (t) => {
  const { c, tempRoot, pictures } = await withApp(t);
  const path = heicFrom(pictures, halvesPng(1200, 900), 'phone');
  const added = await c.call('add_asset', { name: 'board', asset: 'hero', path });
  assert.equal(added.isError, false, added.text);
  const first = added.text.split('\n')[0]!;
  assert.match(first, /^The photo was saved anew to fit in the app: from 1200 by 900 pixels \([\d.]+ KB\) to 1200 by 900 \([\d.]+ KB\)\. It was saved as a JPEG, since an app carries PNG, JPEG, WebP and GIF pictures and not HEIC\.$/);
  assert.equal(readPictureHeader(carried(c.folder, 'hero').bytes)?.type, 'image/jpeg');
  assert.deepEqual(readdirSync(tempRoot), []);
});

test('a large PNG stays a PNG while it fits, is saved as a JPEG without transparency, and is refused with it', { skip: NEEDS_SIPS }, async (t) => {
  const { c, tempRoot, pictures } = await withApp(t);
  // Flat halves of 5000 by 3000: as a PNG it fits at 2048.
  const flat = join(pictures, 'flat.png');
  writeFileSync(flat, halvesPng(5000, 3000, true));
  const kept = await c.call('add_asset', { name: 'board', asset: 'flat', path: flat });
  assert.equal(kept.isError, false, kept.text);
  assert.match(kept.text.split('\n')[0]!, /^The picture was made smaller to fit in the app: from 5000 by 3000 pixels \([\d.]+ KB\) to 2048 by 12\d\d \([\d.]+ KB\)\.$/);
  const flatBytes = carried(c.folder, 'flat').bytes;
  assert.equal(readPictureHeader(flatBytes)?.type, 'image/png');
  assert.equal(flatBytes[25], 6, 'its transparency is kept: color type 6, with alpha');

  // Noise without transparency does not fit as a PNG at 1024: a JPEG.
  const noise = join(pictures, 'noise.png');
  writeFileSync(noise, noisePng(1400, 1000));
  const photo = await c.call('add_asset', { name: 'board', asset: 'noise', path: noise });
  assert.equal(photo.isError, false, photo.text);
  assert.match(photo.text.split('\n')[0]!, /^The photo was (made smaller|saved anew) to fit in the app: from 1400 by 1000 pixels .* It was saved as a JPEG, since as a PNG it did not fit at 1024 pixels on its longer side, and it has no transparent parts\.$/);
  assert.equal(readPictureHeader(carried(c.folder, 'noise').bytes)?.type, 'image/jpeg');

  // Noise with transparency: refused, never flattened.
  const clear = join(pictures, 'clear.png');
  writeFileSync(clear, noisePng(1400, 1000, true));
  const refused = await c.call('add_asset', { name: 'board', asset: 'clear', path: clear });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /^The picture is [\d.]+ MB and 1400 by 1000 pixels, more than the 768 KB \(786432 bytes\) one picture may have; it has an alpha channel, so it can have transparent parts, which a JPEG cannot keep, and as a PNG it does not fit even at 1024 pixels on its longer side, so nothing was added: ask the person to make it smaller first, such as 1024 pixels on its longer side, or give a version without transparent parts\.$/);
  assert.deepEqual(readdirSync(tempRoot), []);
});

test('an animated GIF is never changed: refused as before, with why', async (t) => {
  const { c, tempRoot, pictures } = await withApp(t, { testOnlyFit: { platform: 'darwin' } });
  const path = join(pictures, 'moving.gif');
  writeFileSync(path, animatedGif(5000));
  const r = await c.call('add_asset', { name: 'board', asset: 'moving', path });
  assert.equal(r.isError, true);
  assert.match(r.text, /^The picture is [\d.]+ KB and 5000 by 1 pixels, more than the 4096 pixels a side one picture may have; it is an animated GIF, and making it smaller would keep only its first picture, so nothing was added: ask the person to give an animated GIF of fewer or smaller pictures\.$/);
  assert.deepEqual(readdirSync(tempRoot), []);
});

test('everywhere else the picture is refused with its size, the most allowed and what to do: the setting off, another system, no tool, a tool that fails, hangs, prints too much or is ended by the system', async (t) => {
  const big = noisePng(600, 500);
  assert.ok(big.length > FLOOR_ASSET_BYTES);
  const cases: { options: Partial<AuthoringServerOptions>; tool?: string; runMs?: number; why: RegExp }[] = [
    { options: { shrink: false }, why: /; making pictures smaller is turned off for these tools, so nothing was added: ask the person to make it smaller first, such as 2048 pixels on its longer side as a JPEG, which fits\.$/ },
    { options: { testOnlyFit: { platform: 'linux' } }, why: /; these tools make a picture smaller only on a Mac, so nothing was added: ask the person to make it smaller first, such as 2048 pixels on its longer side as a JPEG, which fits\.$/ },
    { options: { testOnlyFit: { platform: 'darwin', tool: '/nowhere/sips' } }, why: /; the picture tool of this Mac \(\/usr\/bin\/sips\) is not there, so nothing was added: / },
    { options: {}, tool: 'exec /bin/sh -c "exit 3"', why: /; the picture tool of this Mac could not make it smaller, so nothing was added: / },
    { options: {}, tool: 'exec /bin/sleep 30', why: /; the picture tool of this Mac did not finish within 30 seconds, so nothing was added: / },
    // Ended for printing more than a run may, or by the system: a failure, not a run out of time, given time enough to start on a busy machine.
    { options: {}, tool: 'exec /usr/bin/yes', runMs: 5000, why: /; the picture tool of this Mac could not make it smaller, so nothing was added: / },
    { options: {}, tool: 'kill -9 $$', runMs: 5000, why: /; the picture tool of this Mac could not make it smaller, so nothing was added: / },
  ];
  for (const k of cases) {
    const scratch = join(process.env['TMPDIR'] ?? '/tmp', `fit-tool-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(scratch, { recursive: true });
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const tool = k.tool === undefined ? undefined : standIn(scratch, 'tool', k.tool);
    const options = tool === undefined ? k.options : { testOnlyFit: { platform: 'darwin', tool, runMs: k.runMs ?? 500 } };
    const { c, tempRoot, pictures } = await withApp(t, options);
    const path = join(pictures, 'big.png');
    writeFileSync(path, big);
    const started = Date.now();
    const r = await c.call('add_asset', { name: 'board', asset: 'hero', path });
    assert.equal(r.isError, true, r.text);
    // Where the tool can run, the whole file was read and its pixels are said too.
    assert.match(r.text, /^The picture is [\d.]+ KB(?: and 600 by 500 pixels)?, more than the 768 KB \(786432 bytes\) one picture may have/);
    assert.match(r.text, k.why);
    assert.ok(Date.now() - started < 10_000, 'a tool that hangs is ended at its time limit');
    assert.deepEqual(readdirSync(tempRoot), [], 'nothing is left in the temporary folder, also when the tool fails');
  }
});

test('a picture of more pixels than the tool is given is refused before the tool decodes it: by its own header, and by what the tool says of it', async (t) => {
  const scratch = join(process.env['TMPDIR'] ?? '/tmp', `fit-pixels-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(scratch, { recursive: true });
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const ran = join(scratch, 'ran');
  // The stand-in notes each run, answers the question about the size, and fails any other run.
  const tool = standIn(scratch, 'tool', `echo run >> "${ran}"\ncase "$1" in -g) echo "  pixelWidth: 30000"; echo "  pixelHeight: 30000"; echo "  hasAlpha: no";; *) exit 3;; esac`);
  const { c, tempRoot, pictures } = await withApp(t, { testOnlyFit: { platform: 'darwin', tool, runMs: 5000 } });
  // A small PNG whose header names 20000 by 20000 pixels: far more than its bytes suggest.
  const vast = Uint8Array.from(noisePng(8, 8));
  new DataView(vast.buffer).setUint32(16, 20000);
  new DataView(vast.buffer).setUint32(20, 20000);
  const header = readPictureHeader(vast);
  assert.deepEqual([header?.width, header?.height], [20000, 20000]);
  const png = join(pictures, 'vast.png');
  writeFileSync(png, vast);
  const first = await c.call('add_asset', { name: 'board', asset: 'hero', path: png });
  assert.equal(first.isError, true, first.text);
  assert.match(first.text, /^The picture is [\d.]+ KB and 20000 by 20000 pixels, more than the 4096 pixels a side one picture may have; it has more than the 268 million pixels these tools make smaller, so nothing was added: ask the person to make it smaller first, /);
  assert.equal(existsSync(ran), false, 'the tool was not run at all');
  // A HEIC does not say its size to these tools, so the tool is asked, and is not given the picture to decode.
  const heic = Uint8Array.from([0, 0, 0, 24, ...Buffer.from('ftypheic', 'latin1'), 0, 0, 0, 0, ...Buffer.from('mif1heic', 'latin1'), 1, 2, 3, 4]);
  const phone = join(pictures, 'vast.heic');
  writeFileSync(phone, heic);
  const second = await c.call('add_asset', { name: 'board', asset: 'hero', path: phone });
  assert.equal(second.isError, true, second.text);
  assert.match(second.text, /; it has more than the 268 million pixels these tools make smaller, so nothing was added: ask the person to save it as a JPEG first, /);
  assert.equal(readFileSync(ran, 'utf8'), 'run\n', 'the tool was asked the size once and never asked to decode');
  assert.deepEqual(readdirSync(tempRoot), [], 'nothing is left in the temporary folder');
});

test('a HEIC elsewhere is refused with what to do', async (t) => {
  const { c, pictures } = await withApp(t, { testOnlyFit: { platform: 'linux' } });
  // The start of a HEIC: an ftyp box of the heic brand.
  const heic = Uint8Array.from([0, 0, 0, 24, ...Buffer.from('ftypheic', 'latin1'), 0, 0, 0, 0, ...Buffer.from('mif1heic', 'latin1'), 1, 2, 3, 4]);
  const path = join(pictures, 'phone.HEIC');
  writeFileSync(path, heic);
  const r = await c.call('add_asset', { name: 'board', asset: 'hero', path });
  assert.deepEqual(r, { isError: true, text: 'The picture is a HEIC picture of 0.1 KB, a type an app does not carry (it carries PNG, JPEG, WebP and GIF); these tools make a picture smaller only on a Mac, so nothing was added: ask the person to save it as a JPEG first, such as one of 2048 pixels on its longer side, which fits.' });
});

test('a picture from the web or given as data is never made smaller: refused with what to choose instead', async (t) => {
  const wide = halvesPng(5000, 10);
  const server = await httpsServer((req, res) => {
    if (req.url === '/wide.png') res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(wide.length) }).end(Buffer.from(wide));
    else if (req.url === '/heavy.png') {
      const heavy = noisePng(600, 500);
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(heavy.length) }).end(Buffer.from(heavy));
    } else res.writeHead(404).end();
  });
  t.after(() => server.close());
  const lead = leadTo(server.port);
  const { c, tempRoot } = await withApp(t, { fetchHosts: ['pictures.example.com'], testOnlyFetch: { resolve: publicNames().resolve, connect: lead.connect, ca: TEST_CA }, testOnlyFit: { platform: 'darwin', tool: '/nowhere/never-run' } });
  const fetched = await c.call('add_asset', { name: 'board', asset: 'wide', address: 'https://pictures.example.com/wide.png' });
  assert.deepEqual(fetched, { isError: true, text: `The picture is ${(Math.ceil((wide.length / 1024) * 10) / 10).toString()} KB and 5000 by 10 pixels, more than the 4096 pixels a side one picture may have; a picture from the web is not made smaller, so nothing was added: choose a smaller version of it, such as one of 2048 pixels on its longer side.` });
  const heavy = await c.call('add_asset', { name: 'board', asset: 'heavy', address: 'https://pictures.example.com/heavy.png' });
  assert.equal(heavy.isError, true);
  assert.match(heavy.text, /; a picture from the web is not made smaller, so choose a smaller version of it, such as one of 2048 pixels on its longer side\.$/);
  const data = await c.call('add_asset', { name: 'board', asset: 'wide', data: encodeBase64(wide) });
  assert.match(data.text, /; a picture given as data is not made smaller, so nothing was added: make the picture smaller and give its data again, such as 2048 pixels on its longer side as a JPEG\.$/);
  assert.deepEqual(readdirSync(tempRoot), []);
});

test('the setting is on by default and is an option of the server', async () => {
  const { createAuthoringServer } = await import('../src/server.ts');
  await assert.rejects(createAuthoringServer({ drafts: '/nowhere', shrink: 'no' as unknown as boolean }), /shrink must be true or false/);
  assert.equal(HAS_SIPS === true || HAS_SIPS === false, true);
});
