/**
 * A draft whose file carries copies of the apps it includes is a file like
 * any other: a reference a copy answers is answered by the copy, its
 * pictures are found, a copy never answers another draft's reference, and
 * every key by which the tools know "the same app as before" changes when
 * only a copy changes, although the definition's digest does not.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, digest, digestBytesSync, encodeBase64, joinAssets, withIncluded } from '@openappdefinition/core';
import { definitionFileBytes } from '@openappdefinition/host';
import { DraftIndex, appDigest, findParts, invalidPartWords, partInvalid } from '../src/drafts-parts.ts';
import { checkFiles } from '../src/drafts-explain.ts';
import { filesNow } from '../src/server-screen.ts';
import { entryWithDigest } from '../src/page-pictures.ts';
import { openDrafts } from '../src/drafts.ts';
import { DEFAULT_SIZES, sizeBounds } from '../src/sizes.ts';
import { MAX_IMPORT_BYTES } from '../src/drafts-import.ts';
import { png } from './assets-fixtures.ts';
import { DOWNLOADED, downloadedWords } from '../src/screen/words.ts';
import { day, link, tally } from './drafts-parts-fixtures.ts';
import { tempDrafts, tempRoot } from './drafts-fixtures.ts';

type App = Record<string, unknown>;

const BADGE = png(4, 4, [20, 120, 200]);
const OTHER_BADGE = png(4, 4, [200, 120, 20]);

/** A tally whose button says `label`, with a picture of its own: the copy a file carries, or a draft of the folder. */
function copyOf(label: string, version = '1.0.0', picture: Uint8Array = BADGE): App {
  const t = tally(version) as { surfaces: { visual: { views: { summary: { body: { children: Record<string, unknown>[] } } } } } } & App;
  const children = t.surfaces.visual.views.summary.body.children;
  children[1] = { ...children[1], props: { label } };
  children.push({ control: 'core:image', props: { source: 'asset:badge', alt: 'Badge' } });
  return { ...t, assets: { badge: { type: 'image/png', digest: digestBytesSync(picture), data: encodeBase64(picture) } } };
}

/** The day, carrying `copies`. */
function trip(copies: readonly App[]): App {
  return { ...day(), included: copies };
}

/** Writes a draft's definition straight into the drafts folder, as a person or another program may. */
function put(folder: string, name: string, definition: unknown): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, 'app.oad.json'), JSON.stringify(definition, null, 2));
}

function screensOf(result: unknown): string {
  return ((result as { screens?: { text: string }[] }).screens ?? []).map((s) => s.text).join('\n');
}

test('a draft that carries a copy is looked at and opened with the copy drawn and its picture found; a higher draft of that id stands behind it and is said so; a copy never answers another draft', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  put(folder, 'trip', trip([copyOf('Add one (carried)')]));
  const looked = await drafts.lookDraft('trip');
  assert.equal('ok' in looked && looked.ok, true, JSON.stringify(looked).slice(0, 600));
  assert.match(screensOf(looked), /Add one \(carried\)/);

  // The copy's picture is found by digest, for the page and for Download.
  const page = await drafts.pagePictures('trip');
  assert.ok(page.ok);
  const entry = entryWithDigest(page.definition, page.parts, digestBytesSync(BADGE));
  assert.equal(entry?.name, 'badge');
  const got = await page.source.get(digestBytesSync(BADGE));
  assert.deepEqual(got?.bytes, BADGE);
  // The part found for the node is the copy, by what the search resolved.
  assert.equal(page.parts.carried.length, 1);
  assert.equal(page.parts.drafts.length, 0);

  // Opened: the host is given no draft for the part, since the file answers it.
  const start = await drafts.copyForStart('trip');
  assert.ok(start.ok);
  assert.deepEqual(start.copy.included, []);
  assert.notEqual(start.copy.partsKey, '');
  await start.copy.dispose();

  // A draft of the folder with that id, at a higher version that fits and other content: the copy is still the one in use.
  put(folder, 'tally', copyOf('Add one (draft)', '1.5.0', OTHER_BADGE));
  const again = await drafts.lookDraft('trip');
  assert.match(screensOf(again), /Add one \(carried\)/);
  assert.doesNotMatch(screensOf(again), /Add one \(draft\)/);
  const shadow = await drafts.exclusive('trip', () => drafts.shadowOf('trip'));
  assert.equal(shadow, 'In "trip" the copy of Tally (com.example.tally 1.0.0) is used, not the draft "tally" (1.5.0): a copy the file carries answers before any draft. To use the draft instead, take "trip" apart with unpack_app.');

  // Another draft that names the tally finds the draft of the folder, never the copy the trip carries.
  put(folder, 'home', day('^1.0.0', { id: 'com.example.home' }));
  const home = await drafts.lookDraft('home');
  assert.match(screensOf(home), /Add one \(draft\)/);
  const lone = await tempDrafts(t);
  put(lone.folder, 'trip', trip([copyOf('Add one (carried)')]));
  put(lone.folder, 'home', day('^1.0.0', { id: 'com.example.home' }));
  const refused = await lone.drafts.lookDraft('home');
  assert.equal((refused as { code?: string }).code, 'parts');
  assert.match((refused as { message: string }).message, /^No app in the drafts has the id com\.example\.tally that uses\.definitions\.tallyApp names, so it was not opened/);
});

test('every key that stands for the same app changes when only a carried copy changes, while the definition\'s digest stays', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  put(folder, 'trip', trip([copyOf('Add one (carried)')]));
  const read1 = await drafts.readDraft('trip');
  assert.ok(read1.ok);
  const index = new DraftIndex(folder);

  // The key of the parts, and the digest of the app with them.
  const parts1 = await findParts(index, read1.definition, 'trip');
  assert.ok(parts1.ok);
  // What a look opened, what a start copied and timed, the screen's data and what Download writes, before.
  const looked1 = await drafts.ensureLooked('trip');
  assert.ok(looked1.ok);
  const start1 = await drafts.copyForStart('trip');
  assert.ok(start1.ok);
  await start1.copy.dispose();
  const screen1 = await filesNow(drafts, 'trip');
  const doc1 = await drafts.documentFile('trip');
  assert.ok(doc1.ok);

  // Only the copy changes: another label and another picture.
  put(folder, 'trip', trip([copyOf('Add two (carried)', '1.0.0', OTHER_BADGE)]));
  const read2 = await drafts.readDraft('trip');
  assert.ok(read2.ok);
  assert.equal(read2.digest, read1.digest, 'the definition\'s digest leaves the copies out');
  const parts2 = await findParts(index, read2.definition, 'trip');
  assert.ok(parts2.ok);
  assert.notEqual(parts2.parts.key, parts1.parts.key);
  assert.notEqual(appDigest(read2.digest, parts2.parts), appDigest(read1.digest, parts1.parts));

  // A look opens the app again rather than taking the one opened before.
  const looked2 = await drafts.ensureLooked('trip');
  assert.ok(looked2.ok);
  assert.notEqual(looked2.digest, looked1.digest);
  assert.ok(looked2.look !== undefined, 'the changed app was looked at again');
  assert.match(screensOf(looked2.look), /Add two \(carried\)/);
  assert.equal(drafts.lookedDigest('trip'), looked2.digest);

  // A start copies and times the new one: its digest and the key its time is kept under differ.
  const start2 = await drafts.copyForStart('trip');
  assert.ok(start2.ok);
  assert.notEqual(start2.copy.digest, start1.copy.digest);
  assert.notEqual(start2.copy.key, start1.copy.key);
  assert.equal(drafts.checkTime('trip', start1.copy.digest, start1.copy.key) === drafts.checkTime('trip', start2.copy.digest, start2.copy.key) && drafts.checkTime('trip', start2.copy.digest, start2.copy.key) !== undefined, false);
  await start2.copy.dispose();

  // The screen's data: the digest the frame is given by, and the copy it draws.
  const screen2 = await filesNow(drafts, 'trip');
  assert.notEqual(screen2?.digest, screen1?.digest);
  assert.notEqual(screen2?.key, screen1?.key);
  assert.match(JSON.stringify(screen2?.definition), /Add two \(carried\)/);
  assert.doesNotMatch(JSON.stringify(screen2?.definition), /Add one \(carried\)/);

  // Download: what was written before is not given again.
  const doc2 = await drafts.documentFile('trip');
  assert.ok(doc2.ok);
  assert.notEqual(doc2.digest, doc1.digest);
  assert.match(doc2.text, /Add two \(carried\)/);

  // The page's pictures: the new picture is found, the old one no longer.
  const page = await drafts.pagePictures('trip');
  assert.ok(page.ok);
  assert.equal(entryWithDigest(page.definition, page.parts, digestBytesSync(OTHER_BADGE))?.name, 'badge');
  assert.equal(entryWithDigest(page.definition, page.parts, digestBytesSync(BADGE)), undefined);

  // The thread that times a start and works out a change: a file that carries copies is timed only with the key of its parts.
  const files = drafts.files('trip');
  const without = await checkFiles({ definition: files.definition, sample: false, within: folder, data: files.data });
  assert.equal(without.key, undefined);
  const withKey = await checkFiles({ definition: files.definition, sample: false, within: folder, data: files.data, parts: parts2.parts.key });
  assert.equal(typeof withKey.key, 'string');
  assert.ok(withKey.key!.includes(parts2.parts.key));
});

test('Download writes the carried form: what withIncluded gives for the draft, its parts found as the draft finds them, with the pictures the tools hold; the count of apps, and why when it cannot', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  // A draft that includes a draft of the folder, and one whose file carries the copy itself.
  put(folder, 'tally', copyOf('Add one (draft)'));
  put(folder, 'day', day());
  put(folder, 'trip', trip([copyOf('Add one (carried)')]));
  put(folder, 'alone', link('com.example.alone'));
  put(folder, 'lost', day('^1.0.0', { id: 'com.example.lost', tallyId: 'com.example.nowhere' }));
  for (const [name, count] of [['day', 1], ['trip', 1], ['alone', 0]] as const) {
    const doc = await drafts.documentFile(name);
    assert.ok(doc.ok, name);
    assert.equal(doc.included, count, name);
    assert.equal(doc.notCarried, undefined, name);
    // The page puts in each picture by digest, the app's own and the copies', as the frame does.
    const value = JSON.parse(doc.text) as App;
    const source = drafts.pictureSource([name, 'tally']);
    const bytes = new Map<string, Uint8Array>();
    for (const d of [digestBytesSync(BADGE)]) {
      const got = await source.get(d);
      if (got !== undefined) bytes.set(d, got.bytes);
    }
    const included = Array.isArray(value['included']) ? await Promise.all((value['included'] as App[]).map(async (c) => (await joinAssets(c, bytes)).definition)) : undefined;
    const saved = `${JSON.stringify(included === undefined ? value : { ...value, included }, null, 2)}\n`;
    // What core writes for the same draft, its parts as the folder holds them.
    const read = await drafts.readDraft(name);
    assert.ok(read.ok);
    const registry = new MemoryRegistry();
    if (name === 'day') registry.tryAdd(JSON.parse(JSON.stringify((await drafts.readDraft('tally') as { definition: App }).definition)));
    const written = withIncluded(read.definition, registry, { pictures: new Map([[digestBytesSync(BADGE), BADGE]]) });
    assert.ok(written.ok, name);
    assert.equal(saved, `${JSON.stringify(written.definition, null, 2)}\n`, name);
    assert.equal(await digest(JSON.parse(saved)), await digest(read.definition), `${name}: the file is the same definition`);
  }
  const lost = await drafts.documentFile('lost');
  assert.ok(lost.ok);
  assert.equal(lost.included, 0);
  assert.match(lost.notCarried ?? '', /^No app in the drafts has the id com\.example\.nowhere/);
  assert.equal(Object.hasOwn(JSON.parse(lost.text) as object, 'included'), false);
});

test('the setting maxIncluded: an app with 3 parts is refused under 2 and opens under 3; the refusal says the number in force and how to raise it; values outside 0 to 1024 are refused', async (t) => {
  for (const bad of [-1, 1025, 2.5, Number.NaN, '16']) {
    await assert.rejects(openDrafts({ folder: join(tempRoot(t).drafts, 'x'), maxIncluded: bad as number }), { message: 'The most apps one app includes (maxIncluded) must be a whole number from 0 to 1024.' });
  }
  const three = link('com.example.three') as App & { uses: { definitions?: Record<string, unknown> }; parts?: Record<string, unknown> };
  three.uses.definitions = {};
  three.parts = {};
  for (const [i, version] of [[1, '1.0.0'], [2, '1.0.0'], [3, '1.0.0']] as const) {
    three.uses.definitions[`p${i}`] = { id: `com.example.piece${i}`, version: `^${version}` };
    three.parts[`p${i}`] = { definition: `p${i}` };
  }
  for (const [most, ok] of [[2, false], [3, true]] as const) {
    const root = tempRoot(t);
    const drafts = await openDrafts({ folder: root.drafts, maxIncluded: most });
    for (let i = 1; i <= 3; i++) put(drafts.folder, `piece-${i}`, link(`com.example.piece${i}`));
    put(drafts.folder, 'three', three);
    const looked = await drafts.lookDraft('three');
    if (ok) assert.equal((looked as { ok?: boolean }).ok, true, JSON.stringify(looked).slice(0, 400));
    else assert.equal((looked as { message?: string }).message, 'This app includes more than 2 apps in all, counting the parts of its parts and the copies its files carry (the setting maxIncluded is 2, and oad author --max-included raises it), so it was not opened: use fewer parts, or put what several of them do into one app.');
  }
  // Copies count as parts: the trip carries one and includes it, so under 0 it is refused.
  const root = tempRoot(t);
  const none = await openDrafts({ folder: root.drafts, maxIncluded: 0 });
  put(none.folder, 'trip', trip([copyOf('Add one (carried)')]));
  assert.match((await none.lookDraft('trip') as { message: string }).message, /^This app includes more than 0 apps in all, counting the parts of its parts and the copies its files carry \(the setting maxIncluded is 0/);
});

test('a part that does not pass its checks is named by both wordings of core: an included definition and a carried copy', async (t) => {
  assert.deepEqual(partInvalid('included definition com.example.tally@1.0.0 has 2 error(s): ref.unknown at /x; schema at /y'), { carried: false, id: 'com.example.tally', version: '1.0.0', first: 'ref.unknown at /x' });
  assert.deepEqual(partInvalid('included carried copy of the definition com.example.tally@1.0.0 has 1 error(s): ref.unknown at /x'), { carried: true, id: 'com.example.tally', version: '1.0.0', first: 'ref.unknown at /x' });
  assert.equal(partInvalid('something else'), undefined);
  const { folder, drafts } = await tempDrafts(t);
  const bad = copyOf('Add one (carried)') as App & { actions: Record<string, unknown> };
  bad.actions = { add: { description: 'Broken.', steps: [{ set: 'state.nothing', to: '=1' }] } };
  put(folder, 'trip', trip([bad]));
  const looked = await drafts.lookDraft('trip');
  assert.equal((looked as { code?: string }).code, 'parts');
  assert.match((looked as { message: string }).message, /^The copy of com\.example\.tally 1\.0\.0 that this app's file carries does not pass its checks, so it was not opened: it came with the file and is used as it came, so to change it take the draft apart first with unpack_app, then fix the draft it becomes; its first problem is /);
  const parts = await findParts(new DraftIndex(folder), (await drafts.readDraft('trip') as { definition: App }).definition, 'trip');
  assert.ok(parts.ok);
  assert.equal(invalidPartWords([{ code: 'part.invalid', message: 'included definition com.example.tally@1.0.0 has 1 error(s): x at /y' }], parts.parts, 'no'), undefined, 'a copy is never read as a draft of that id');
});

test('the file of a draft and a file import_app reads make room for the copies it carries, at the bound the host reads a definition file by', () => {
  for (const d of [1024, 2_621_440, 16 * 1024 * 1024]) assert.equal(sizeBounds(d).definitionFileBytes, definitionFileBytes(d));
  assert.equal(MAX_IMPORT_BYTES, DEFAULT_SIZES.definitionFileBytes);
  assert.equal(DEFAULT_SIZES.definitionFileBytes, 2 * DEFAULT_SIZES.fileBytes);
});

test('the line after Download: today\'s line for an app that includes nothing, the count of apps it carries, and why it carries none when the tools could not write them in', () => {
  assert.equal(downloadedWords({ included: 0 }), DOWNLOADED);
  assert.equal(downloadedWords({ included: 0 }), 'Downloaded. The file holds the app, not what you entered.');
  assert.equal(downloadedWords({ included: 1 }), 'Downloaded. The file holds the app and the app it includes, not what you entered.');
  assert.equal(downloadedWords({ included: 2 }), 'Downloaded. The file holds the app and the 2 apps it includes, not what you entered.');
  assert.equal(downloadedWords({ included: 0, notCarried: 'definition com.example.tally ^1.0.0 was not found.' }), 'Downloaded. The file holds the app, not what you entered. It does not hold the apps it includes, so it will not open alone: definition com.example.tally ^1.0.0 was not found.');
});
