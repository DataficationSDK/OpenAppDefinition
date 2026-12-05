/**
 * Definitions kept unfinished in a drafts folder shared with others: at
 * most five, two copies of the tools on one folder, an app that appears
 * under the name of one, the refusals that keep nothing, and what lists,
 * counts and cleans the apps of the folder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digestBytesSync } from '@openappdefinition/core';
import { MAX_DRAFTS, openDrafts } from '../src/drafts.ts';
import type { DraftRefusal } from '../src/drafts.ts';
import { MAX_UNFINISHED, UNFINISHED_FOLDER } from '../src/drafts-unfinished.ts';
import { png } from './assets-fixtures.ts';
import { AGENT, counter, listing, tempDrafts, tempRoot } from './drafts-fixtures.ts';
import { connected } from './server-helpers.ts';
import { MEND_CONFIRM, keptFile, keptRecord, secondCopy, twoWrong } from './unfinished-fixtures.ts';

function refused(r: { ok: boolean }): DraftRefusal {
  assert.equal(r.ok, false, JSON.stringify(r).slice(0, 300));
  return r as DraftRefusal;
}

/** Every file below `dir` with its bytes, by its path from there. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (from: string): void => {
    for (const e of readdirSync(join(dir, from), { withFileTypes: true })) {
      const path = from === '' ? e.name : `${from}/${e.name}`;
      if (e.isDirectory()) walk(path);
      else out.set(path, readFileSync(join(dir, path), 'base64'));
    }
  };
  walk('');
  return out;
}

test('at most five are kept: the sixth drops the one untouched longest and says which; they do not count against the most apps a folder keeps', async (t) => {
  const c = await connected(t, { screen: false });
  for (const n of [1, 2, 3, 4, 5]) assert.equal((await c.call('create_app', { name: `u${n}`, definition: twoWrong(), intent: `Try ${n}` })).isError, true);
  assert.equal(MAX_UNFINISHED, 5);
  // u3 was touched longest ago; u1 a moment after it.
  const now = Date.now() / 1000;
  utimesSync(keptFile(c.folder, 'u3'), now - 3600, now - 3600);
  utimesSync(keptFile(c.folder, 'u1'), now - 1800, now - 1800);
  const sixth = await c.call('create_app', { name: 'u6', definition: twoWrong(), intent: 'Try 6' });
  assert.equal(sixth.isError, true);
  assert.equal(sixth.text.split('\n').at(-1), 'At most 5 unfinished definitions are kept, so "u3", the one left untouched longest, was dropped.');
  assert.deepEqual(listing(join(c.folder, UNFINISHED_FOLDER)), ['u1.json', 'u2.json', 'u4.json', 'u5.json', 'u6.json']);
  // A mend touches it: u1 is then not the one dropped next.
  await c.call('change_app', { name: 'u1', patch: MEND_CONFIRM, intent: 'Mend' });
  utimesSync(keptFile(c.folder, 'u2'), now - 900, now - 900);
  const seventh = await c.call('create_app', { name: 'u7', definition: twoWrong(), intent: 'Try 7' });
  assert.match(seventh.text, /so "u2", the one left untouched longest, was dropped\.$/);
  assert.deepEqual(listing(join(c.folder, UNFINISHED_FOLDER)), ['u1.json', 'u4.json', 'u5.json', 'u6.json', 'u7.json']);

  // One folder fewer than the most apps a folder keeps, made by hand: with five unfinished definitions kept, an app is still made.
  for (let i = 0; i < MAX_DRAFTS - 1; i++) {
    mkdirSync(join(c.folder, `filler-${i}`));
    writeFileSync(join(c.folder, `filler-${i}`, 'note.txt'), 'x');
  }
  const made = await c.call('create_app', { name: 'last', definition: counter(), intent: 'The last one' });
  assert.equal(made.isError, false, made.text);
  // Now the folder is full: a definition that fails its checks is refused as full, before its checks, and is not kept.
  const full = await c.call('create_app', { name: 'over', definition: twoWrong(), intent: 'One more' });
  assert.match(full.text, /^The drafts folder holds 200 apps, the most it keeps\./);
  assert.ok(!existsSync(keptFile(c.folder, 'over')));
});

test('two copies of the tools on one folder: one keeps a definition, the other lists and mends it, neither takes it for an app, and two changes at once lose nothing', async (t) => {
  const a = await connected(t, { screen: false });
  const b = await secondCopy(t, a.folder);
  await a.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Count presses' });
  assert.deepEqual(await b.served.drafts.listDrafts(), []);
  assert.deepEqual(await b.served.drafts.names(), []);
  assert.match((await b.call('list_apps')).text, /^There are no apps yet\. create_app makes one\.\n\n.*\ntally: "Counter", version 1\.0\.0, unfinished, 2 diagnostics remain$/);
  const mended = await b.call('change_app', { name: 'tally', patch: MEND_CONFIRM, intent: 'Take out the confirm' });
  assert.match(mended.text, /^The app is not made yet: the patch was kept/);
  assert.match((await a.call('read_app', { name: 'tally' })).text, /\nWhat its last check found \(1 diagnostic\):\n- expression\.syntax/);

  // Changes at once from both copies: each is kept or refused as in use, and every one kept is in the file.
  const keys = ['a1', 'b1', 'a2', 'b2'];
  const results = await Promise.all(keys.map((k) => (k.startsWith('a') ? a : b).call('change_app', { name: 'tally', patch: [{ op: 'add', path: `/state/${k}`, value: { type: 'integer', initial: 0, description: k } }], intent: `Add ${k}` })));
  const kept: string[] = [];
  results.forEach((r, i) => {
    assert.equal(r.isError, true);
    if (r.text.startsWith('The app is not made yet: the patch was kept')) kept.push(keys[i]!);
    else assert.match(r.text, /^"tally" is being changed right now by another process|^"tally" changed while/, r.text);
  });
  assert.ok(kept.length >= 1);
  t.diagnostic(`changes kept: ${kept.join(', ')}; refused as in use: ${keys.filter((k) => !kept.includes(k)).join(', ') || 'none'}`);
  const record = keptRecord(a.folder, 'tally');
  const state = (record['definition'] as { state: Record<string, unknown> }).state;
  for (const k of keys) assert.equal(Object.hasOwn(state, k), kept.includes(k), k);
  assert.equal(record['changes'], 1 + kept.length);
  assert.deepEqual(listing(join(a.folder, UNFINISHED_FOLDER)), ['tally.json'], 'no half-written file is left');
});

test('an app that appears under the name of an unfinished definition: nothing is overwritten, the mend is refused in plain words and the definition is kept under a name of its own', async (t) => {
  const c = await connected(t, { screen: false });
  const other = await secondCopy(t, c.folder);
  await c.call('create_app', { name: 'other', definition: counter(), intent: 'Count' });
  await c.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Count presses' });
  // Put there by other means: by hand, or by a copy of the tools that does not know of unfinished definitions.
  cpSync(join(c.folder, 'other'), join(c.folder, 'tally'), { recursive: true });
  const app = snapshot(join(c.folder, 'tally'));
  const keptBytes = readFileSync(keptFile(c.folder, 'tally'));

  // create_app under the name: refused as for any app, from either copy; nothing is kept or changed.
  assert.deepEqual(await other.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Again' }), { isError: true, text: 'An app named "tally" exists already. Change it with change_app, or choose another name.' });
  assert.deepEqual(readFileSync(keptFile(c.folder, 'tally')), keptBytes);
  // list_apps names both; read_app reads the app and says the other is there.
  const list = (await c.call('list_apps')).text;
  assert.match(list, /^tally: "Counter", version 1\.0\.0, /m);
  assert.match(list, /\ntally: "Counter", version 1\.0\.0, unfinished, 2 diagnostics remain; an app of the same name is here too, and change_app on "tally" first keeps this one under a name of its own$/);
  const read = (await c.call('read_app', { name: 'tally' })).text;
  assert.match(read, /^"tally", version 1\.0\.0:\n/);
  assert.match(read, /\n\nA definition kept unfinished has the name "tally" too: the next change_app on "tally" changes nothing and keeps that definition under a name of its own\.$/);

  // The mend is refused, nothing of the app changes, and the definition is kept as "tally-2", byte for byte.
  const mend = await c.call('change_app', { name: 'tally', patch: MEND_CONFIRM, intent: 'Take out the confirm' });
  assert.deepEqual(mend, { isError: true, text: 'Nothing was changed: an app named "tally" is in the drafts folder now, put there by other means while a definition of the same name was kept unfinished. So that a patch meant for one never changes the other, the unfinished definition is kept now as "tally-2": mend it with change_app on "tally-2". "tally" is the app: read_app shows it, and change_app changes it.' });
  assert.deepEqual(snapshot(join(c.folder, 'tally')), app);
  assert.ok(!existsSync(keptFile(c.folder, 'tally')));
  assert.deepEqual(readFileSync(keptFile(c.folder, 'tally-2')), keptBytes);
  // From then on each name is what it says.
  assert.match((await c.call('change_app', { name: 'tally-2', patch: MEND_CONFIRM, intent: 'Take out the confirm' })).text, /^The app is not made yet: the patch was kept/);
  const changed = await c.call('change_app', { name: 'tally', patch: [{ op: 'replace', path: '/meta/description', value: 'Counts more.' }], intent: 'Say more' });
  assert.equal(changed.isError, false, changed.text);
  assert.match(changed.text, /^Changed "tally" to version 1\.0\.1, /);
});

test('the refusals that are not of the checks keep nothing, nor does a definition from a file that fails its checks', async (t) => {
  const { root, folder, drafts } = await tempDrafts(t, { maxDefinitionBytes: 1024 * 1024 });
  const none = (): void => assert.deepEqual(listing(join(folder, UNFINISHED_FOLDER)), []);
  const big = twoWrong({ meta: { name: 'Big', description: 'x'.repeat(1024 * 1024) } });
  const photo = png(4, 4);
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['bad-input', { definition: twoWrong(), intent: '' }, /^intent must say/],
    ['bad-input', { definition: big, intent: 'x' }, /^definition is 1\.1 MB as JSON/],
    ['asset', { definition: { ...twoWrong(), assets: { photo: { type: 'image/png', digest: digestBytesSync(photo), width: 4, height: 4 } } }, intent: 'x' }, /names a picture these tools do not hold/],
    ['parts', { definition: twoWrong({ uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { tally: { id: 'com.example.nowhere', version: '^1.0.0' } } } }), intent: 'x' }, /./],
  ];
  for (const [code, input, words] of cases) {
    const r = refused(await drafts.createDraft({ name: 'tally', by: AGENT, ...input } as never));
    assert.equal(r.code, code, r.message);
    assert.match(r.message, words);
    assert.equal(r.kept, undefined);
    none();
  }
  // A name in use.
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'x', by: AGENT })).ok);
  assert.equal(refused(await drafts.createDraft({ name: 'counter', definition: twoWrong(), intent: 'x', by: AGENT })).code, 'exists');
  none();
  // A definition from a file that fails its checks: nothing is made, and nothing is kept.
  const fromFile = refused(await drafts.createDraft({ name: 'imported', definition: twoWrong(), intent: 'x', by: AGENT, fromFile: { digest: 'a'.repeat(64) } }));
  assert.equal(fromFile.code, 'checks');
  assert.match(fromFile.message, /^The definition does not pass its checks, so nothing was written\./);
  none();
  // A folder that cannot be written to.
  const locked = join(root, 'locked');
  const store = await openDrafts({ folder: locked });
  chmodSync(locked, 0o500);
  try {
    assert.equal(refused(await store.createDraft({ name: 'tally', definition: twoWrong(), intent: 'x', by: AGENT })).code, 'unwritable');
    assert.deepEqual(listing(locked), []);
  } finally {
    chmodSync(locked, 0o700);
  }
});

test('a picture an unfinished definition names is kept by the sweep of the kept pictures, which reads its file as it reads an app\'s', async (t) => {
  const { root } = tempRoot(t);
  const folder = join(root, 'drafts');
  const drafts = await openDrafts({ folder, pictures: { graceMs: 0 } });
  const photo = png(6, 6);
  assert.ok((await drafts.createDraft({ name: 'board', definition: counter(), intent: 'A board', by: AGENT })).ok);
  assert.ok((await drafts.addAsset({ name: 'board', asset: 'photo', bytes: photo, by: AGENT })).ok);
  const entry = { type: 'image/png', digest: digestBytesSync(photo), width: 6, height: 6 };
  const kept = refused(await drafts.createDraft({ name: 'tally', definition: { ...twoWrong(), assets: { photo: entry } }, intent: 'A photo', by: AGENT }));
  assert.equal(kept.kept, true, kept.message);
  // The person removes the app that held the picture: only the unfinished definition names it now.
  rmSync(join(folder, 'board'), { recursive: true });
  await drafts.pictures.sweep();
  assert.equal(await drafts.pictures.has(digestBytesSync(photo)), true, 'the picture was swept although the unfinished definition names it');
  // Once nothing names it, the same sweep removes it.
  assert.ok((await drafts.createDraft({ name: 'tally', definition: counter(), intent: 'No photo', by: AGENT })).ok);
  await drafts.pictures.sweep();
  assert.equal(await drafts.pictures.has(digestBytesSync(photo)), false);
});
